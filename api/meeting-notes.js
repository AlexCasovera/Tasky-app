// api/meeting-notes.js
import { createClient } from '@supabase/supabase-js';
import webpush from 'web-push';

export const maxDuration = 300;

const DEFAULT_MODELS = ['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'];

const VAPID_PUBLIC_KEY =
  process.env.VAPID_PUBLIC_KEY ||
  process.env.VITE_VAPID_PUBLIC_KEY ||
  'BHwkF10ChvQHdkA8haU2qwiLokceGAgQeWqmyE-3R0ZiygmKWXv50YVjCI3TauwJ5OyS47iUsz0wotPEPV8gH_8';

const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@tasky.app';

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

async function getConfiguredModels(supabase) {
  if (!supabase) return DEFAULT_MODELS;
  try {
    const { data } = await supabase
      .from('app_config')
      .select('value')
      .eq('key', 'gemini_models')
      .single();

    if (data?.value) {
      const parsed = data.value
        .split(',')
        .map(m => m.trim())
        .filter(Boolean);
      if (parsed.length > 0) return parsed;
    }
  } catch {
    // Fall back to defaults
  }
  return DEFAULT_MODELS;
}

async function discoverFlashModels(apiKey) {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`);
    if (!res.ok) return [];
    const json = await res.json();
    return (json.models || [])
      .filter(
        m =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          m.name?.includes('flash') &&
          !m.name.includes('embedding') &&
          !m.name.includes('tts')
      )
      .map(m => m.name.replace(/^models\//, ''))
      .slice(0, 3);
  } catch {
    return [];
  }
}

function formatSpeakerTurns(rawText) {
  if (!rawText || !rawText.trim()) return '';
  const normalized = rawText
    .replace(/\r\n/g, '\n')
    .replace(
      /(?:^|\n+|(?<=[.!?])\s+)(?=(?:Speaker\s+\d+|[A-Z][a-zA-Z0-9'-]+(?:\s+[A-Z][a-zA-Z0-9.'-]*){0,2}):\s)/g,
      '\n\n'
    );

  return normalized
    .split(/\n{2,}/)
    .map(l => l.trim())
    .filter(Boolean)
    .join('\n\n');
}

async function notifyMeetingReady(supabase, targetName, meetingTitle, actionCount, isError = false, errorMsg = '') {
  if (!supabase || !targetName) return;

  const bellText = isError
    ? `⚠️ Meeting Notes Failed ("${meetingTitle}"): ${errorMsg}. Open Tools → Meeting Note Taker to retry.`
    : `🎙️ Meeting Notes Ready: "${meetingTitle}" (${actionCount} action item${actionCount === 1 ? '' : 's'} extracted)`;

  await supabase
    .from('notifications')
    .insert({
      text: bellText,
      type: isError ? 'deadline' : 'new_task',
      target_type: 'userName',
      target_value: targetName,
      read: false
    })
    .catch(() => {});

  const { data: profile } = await supabase
    .from('profiles')
    .select('slack_user_id, push_subscription, push_subscriptions')
    .eq('name', targetName)
    .single();

  if (!profile) return;

  const slackToken = process.env.SLACK_BOT_TOKEN;
  const slackUserId = (profile.slack_user_id || '').trim();
  if (slackToken && slackUserId) {
    await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${slackToken}`
      },
      body: JSON.stringify({
        channel: slackUserId,
        text: bellText
      })
    }).catch(() => {});
  }

  if (VAPID_PRIVATE_KEY) {
    const subsMap = new Map();
    if (Array.isArray(profile.push_subscriptions)) {
      profile.push_subscriptions.forEach(s => {
        if (s?.endpoint) subsMap.set(s.endpoint, s);
      });
    }
    if (profile.push_subscription?.endpoint && !subsMap.has(profile.push_subscription.endpoint)) {
      subsMap.set(profile.push_subscription.endpoint, profile.push_subscription);
    }

    const payload = JSON.stringify({
      title: isError ? '⚠️ Meeting Notes Failed' : '🎙️ Meeting Notes Ready',
      body: bellText,
      message: bellText,
      url: '/'
    });

    await Promise.allSettled(
      Array.from(subsMap.values()).map(sub => webpush.sendNotification(sub, payload, { TTL: 14400 }))
    );
  }
}

async function uploadToGeminiFilesApi(audioBuffer, mimeType, displayName, geminiKey) {
  const initRes = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${geminiKey}`,
    {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(audioBuffer.byteLength),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ file: { display_name: displayName } })
    }
  );

  const uploadUrl = initRes.headers.get('x-goog-upload-url');
  if (!initRes.ok || !uploadUrl) {
    throw new Error(`Gemini Files API init failed (${initRes.status})`);
  }

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(audioBuffer.byteLength),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize'
    },
    body: audioBuffer
  });

  const uploadJson = await uploadRes.json();
  if (!uploadRes.ok || !uploadJson.file?.uri) {
    throw new Error(uploadJson.error?.message || 'Gemini Files API upload failed');
  }

  let fileMeta = uploadJson.file;
  for (let i = 0; i < 20 && fileMeta.state === 'PROCESSING'; i++) {
    await new Promise(r => setTimeout(r, 1500));
    const pollRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${fileMeta.name}?key=${geminiKey}`
    );
    if (pollRes.ok) {
      fileMeta = await pollRes.json();
    }
  }

  if (fileMeta.state === 'FAILED') {
    throw new Error('Gemini audio processing failed.');
  }

  return fileMeta;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const apiKeys = [process.env.GEMINI_FREE_API_KEY, process.env.GEMINI_API_KEY].filter(Boolean);
  if (apiKeys.length === 0) {
    return res.status(500).json({ error: 'GEMINI_FREE_API_KEY or GEMINI_API_KEY is not set in Vercel environment variables.' });
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY;

  const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

  const {
    meetingId = '',
    createdBy = '',
    audioUrl,
    mimeType = 'audio/webm',
    storagePath = '',
    meetingTitle = '',
    teamMembers = [],
    companies = [],
    todayDate = new Date().toISOString().split('T')[0]
  } = req.body || {};

  if (!audioUrl) {
    return res.status(400).json({ error: 'Missing audioUrl.' });
  }

  let uploadedGeminiFile = null;
  let activeKeyUsed = apiKeys[0];
  let succeeded = false;

  try {
    const audioRes = await fetch(audioUrl);
    if (!audioRes.ok) {
      throw new Error(`Could not fetch uploaded audio (${audioRes.status}).`);
    }

    const rawBuffer = Buffer.from(await audioRes.arrayBuffer());
    const cleanMime = (mimeType || audioRes.headers.get('content-type') || 'audio/webm').split(';')[0].trim();

    const memberListStr = teamMembers.length > 0 ? teamMembers.join(', ') : 'None provided';
    const companyListStr = companies.length > 0 ? companies.join(', ') : 'None provided';

    const promptText = `You are an executive assistant taking structured meeting notes for an operations team using Tasky.
Today's date is ${todayDate}.
${meetingTitle ? `Meeting Title Hint: "${meetingTitle}"` : ''}

Known Team Members: ${memberListStr}
Known Companies: ${companyListStr}

Listen carefully to the entire meeting recording and return a JSON object with:
1. "suggested_title": A concise, clear meeting title (use the hint if provided and relevant, otherwise generate one from the topic).
2. "summary": A clean, well-organized summary of the meeting with key discussion points and decisions made (use bullet points with "• " and blank lines between sections for readability).
3. "action_items": An array of concrete, actionable follow-up tasks or appointments mentioned in the meeting. For each item:
   - "title": Short, actionable task title.
   - "description": Specific context/details from the meeting needed to complete the task.
   - "suggested_assignee": Exact name from Known Team Members if mentioned or clearly implied, otherwise "" (empty string).
   - "suggested_company": Exact name from Known Companies if mentioned or clearly implied, otherwise "" (empty string).
   - "priority": "High" if urgent/time-sensitive, otherwise "Standard".
   - "suggested_date": YYYY-MM-DD deadline or appointment date if mentioned (relative to ${todayDate}), otherwise "${todayDate}".
   - "suggested_time": If a specific start time or appointment time is mentioned (e.g., "1:00 PM", "9:30 AM"), return it in 24-hour "HH:MM" format (e.g., "13:00", "09:30"). Otherwise return "" (empty string).
4. "transcript": A clean, accurate verbatim transcript of the entire meeting. CRITICAL FORMATTING RULE: Put the full speaker name followed by a colon on the SAME line as the start of their speech, and separate each speaker turn with a blank line (\\n\\n), like:
Adrian R.: [what they said]

Alex M.: [what they said]

Never put the speaker's name on a separate line from their dialogue. Use Known Team Members' names when identifiable, otherwise "Speaker 1:", "Speaker 2:", etc.`;

    const configuredModels = await getConfiguredModels(supabase);
    let geminiData = null;
    let lastError = '';

    for (const currentKey of apiKeys) {
      activeKeyUsed = currentKey;
      uploadedGeminiFile = null;
      let audioPart;
      let sawNotFound = false;

      if (rawBuffer.byteLength > 19 * 1024 * 1024) {
        uploadedGeminiFile = await uploadToGeminiFilesApi(
          rawBuffer,
          cleanMime,
          meetingTitle || `meeting-${Date.now()}`,
          currentKey
        );
        audioPart = {
          fileData: {
            mimeType: uploadedGeminiFile.mimeType || cleanMime,
            fileUri: uploadedGeminiFile.uri
          }
        };
      } else {
        audioPart = {
          inlineData: {
            mimeType: cleanMime,
            data: rawBuffer.toString('base64')
          }
        };
      }

      const requestBody = {
        contents: [
          {
            role: 'user',
            parts: [{ text: promptText }, audioPart]
          }
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              suggested_title: { type: 'STRING' },
              summary: { type: 'STRING' },
              action_items: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    title: { type: 'STRING' },
                    description: { type: 'STRING' },
                    suggested_assignee: { type: 'STRING' },
                    suggested_company: { type: 'STRING' },
                    priority: { type: 'STRING' },
                    suggested_date: { type: 'STRING' },
                    suggested_time: { type: 'STRING' }
                  },
                  required: [
                    'title',
                    'description',
                    'suggested_assignee',
                    'suggested_company',
                    'priority',
                    'suggested_date',
                    'suggested_time'
                  ]
                }
              },
              transcript: { type: 'STRING' }
            },
            required: ['suggested_title', 'summary', 'action_items', 'transcript']
          }
        }
      };

      for (const model of configuredModels) {
        try {
          const apiRes = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${currentKey}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(requestBody)
            }
          );

          const json = await apiRes.json();
          if (apiRes.ok) {
            geminiData = json;
            break;
          }
          if (apiRes.status === 404) sawNotFound = true;
          lastError = json.error?.message || `Gemini ${model} failed (${apiRes.status})`;
        } catch (err) {
          lastError = err.message;
        }
      }

      if (!geminiData && sawNotFound) {
        const discovered = await discoverFlashModels(currentKey);
        for (const model of discovered) {
          if (configuredModels.includes(model)) continue;
          try {
            const apiRes = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${currentKey}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(requestBody)
              }
            );

            const json = await apiRes.json();
            if (apiRes.ok) {
              geminiData = json;
              break;
            }
          } catch {
            // continue
          }
        }
      }

      // Clean up temporary Files API upload on this key before switching keys or finishing
      if (uploadedGeminiFile?.name) {
        fetch(`https://generativelanguage.googleapis.com/v1beta/${uploadedGeminiFile.name}?key=${currentKey}`, {
          method: 'DELETE'
        }).catch(() => {});
        uploadedGeminiFile = null;
      }

      if (geminiData) break;
    }

    if (!geminiData) {
      throw new Error(lastError || 'Gemini meeting analysis failed. Please try again.');
    }

    const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(rawText);

    const finalTitle = meetingTitle.trim() || parsed.suggested_title || 'Meeting Notes';
    const finalSummary = parsed.summary || '';
    const finalTranscript = formatSpeakerTurns(parsed.transcript || '');
    const formattedActions = (Array.isArray(parsed.action_items) ? parsed.action_items : []).map((a, idx) => ({
      id: `act-${Date.now()}-${idx}`,
      title: a.title || '',
      description: a.description || '',
      suggested_assignee: a.suggested_assignee || '',
      suggested_company: a.suggested_company || '',
      priority: a.priority === 'High' ? 'High' : 'Standard',
      suggested_date: a.suggested_date || todayDate,
      suggested_time: /^\d{2}:\d{2}$/.test(String(a.suggested_time || '').trim())
        ? String(a.suggested_time).trim()
        : '',
      created: false
    }));

    if (supabase && meetingId) {
      await supabase
        .from('meeting_notes')
        .update({
          title: finalTitle,
          status: 'completed',
          summary: finalSummary,
          action_items: formattedActions,
          transcript: finalTranscript,
          audio_url: null,
          storage_path: null
        })
        .eq('id', meetingId);
    }

    succeeded = true;

    if (createdBy) {
      await notifyMeetingReady(supabase, createdBy, finalTitle, formattedActions.length, false);
    }

    return res.status(200).json({
      success: true,
      suggestedTitle: finalTitle,
      summary: finalSummary,
      actionItems: formattedActions,
      transcript: finalTranscript
    });
  } catch (err) {
    console.error('Meeting Notes API Error:', err);

    if (supabase && meetingId) {
      await supabase
        .from('meeting_notes')
        .update({
          status: 'failed',
          summary: `⚠️ Processing error: ${err.message}`
        })
        .eq('id', meetingId)
        .catch(() => {});
    }

    if (createdBy) {
      await notifyMeetingReady(
        supabase,
        createdBy,
        meetingTitle || 'Meeting Recording',
        0,
        true,
        err.message
      );
    }

    return res.status(500).json({ error: err.message });
  } finally {
    if (uploadedGeminiFile?.name) {
      fetch(`https://generativelanguage.googleapis.com/v1beta/${uploadedGeminiFile.name}?key=${activeKeyUsed}`, {
        method: 'DELETE'
      }).catch(() => {});
    }
    if (succeeded && supabase && storagePath) {
      supabase.storage.from('task-proofs').remove([storagePath]).catch(() => {});
    }
  }
}