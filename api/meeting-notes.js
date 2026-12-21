// api/meeting-notes.js
import { createClient } from '@supabase/supabase-js';
import webpush from 'web-push';

export const maxDuration = 300;
const TOTAL_BUDGET_MS = 270000; // Leave 30s buffer before Vercel's 300s hard timeout
const PER_MODEL_MAX_TIMEOUT_MS = 90000; // Up to 90s per model for longer recordings

// Highest free tier first -> lighter free fallbacks
const FREE_MEETING_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite'
];

// Paid Tier 1 flagship models — used ONLY after all free retries fail, preserving top quality
const PAID_MEETING_MODELS = [
  'gemini-4-carbon',
  'gemini-3.1-pro-preview',
  'gemini-4-hydrogen'
];

// Retry pauses (ms) on the FREE key before escalating to Paid
const FREE_TIER_RETRY_DELAYS_MS = [0, 15000, 30000];

const VAPID_PUBLIC_KEY =
  process.env.VAPID_PUBLIC_KEY ||
  process.env.VITE_VAPID_PUBLIC_KEY ||
  'BHwkF10ChvQHdkA8haU2qwiLokceGAgQeWqmyE-3R0ZiygmKWXv50YVjCI3TauwJ5OyS47iUsz0wotPEPV8gH_8';

const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@tasky.app';

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function discoverAvailableModels(apiKey, preferPro = true) {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`, {
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) return [];
    const json = await res.json();
    const candidates = (json.models || [])
      .filter(
        m =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          !m.name.includes('embedding') &&
          !m.name.includes('tts') &&
          !m.name.includes('image') &&
          !m.name.includes('live') &&
          !m.name.includes('transcribe')
      )
      .map(m => m.name.replace(/^models\//, ''));

    if (preferPro) {
      const strong = candidates.filter(
        n => n.includes('carbon') || n.includes('hydrogen') || n.includes('pro') || n.includes('flash')
      );
      return strong.slice(0, 4);
    }
    return candidates.filter(n => n.includes('flash')).slice(0, 3);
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

  try {
    await supabase
      .from('notifications')
      .insert({
        text: bellText,
        type: isError ? 'deadline' : 'new_task',
        target_type: 'userName',
        target_value: targetName,
        read: false
      });
  } catch {
    // ignore notification insert errors
  }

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
      body: JSON.stringify({ file: { display_name: displayName } }),
      signal: AbortSignal.timeout(20000)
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
    body: audioBuffer,
    signal: AbortSignal.timeout(60000)
  });

  const uploadJson = await uploadRes.json();
  if (!uploadRes.ok || !uploadJson.file?.uri) {
    throw new Error(uploadJson.error?.message || 'Gemini Files API upload failed');
  }

  let fileMeta = uploadJson.file;
  for (let i = 0; i < 30 && fileMeta.state === 'PROCESSING'; i++) {
    await sleep(1500);
    const pollRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${fileMeta.name}?key=${geminiKey}`,
      { signal: AbortSignal.timeout(10000) }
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

  const deadline = Date.now() + TOTAL_BUDGET_MS;

  const freeKey = process.env.GEMINI_FREE_API_KEY;
  const paidKey = process.env.GEMINI_API_KEY;

  const keyPlans = [];
  if (freeKey) {
    keyPlans.push({
      key: freeKey,
      models: FREE_MEETING_MODELS,
      tierLabel: 'free',
      retryDelays: FREE_TIER_RETRY_DELAYS_MS
    });
  }
  if (paidKey && paidKey !== freeKey) {
    keyPlans.push({
      key: paidKey,
      models: PAID_MEETING_MODELS,
      tierLabel: 'paid',
      retryDelays: [0]
    });
  }

  if (keyPlans.length === 0) {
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
    userId = '',
    createdBy = '',
    durationSeconds = 0,
    audioUrl = '',
    existingTranscript = '',
    reanalyzeTranscript = false,
    mimeType = 'audio/webm',
    storagePath = '',
    meetingTitle = '',
    teamMembers = [],
    companies = [],
    todayDate = new Date().toISOString().split('T')[0]
  } = req.body || {};

  if (!audioUrl && !(reanalyzeTranscript && existingTranscript.trim())) {
    return res.status(400).json({ error: 'Missing audioUrl or transcript to analyze.' });
  }

  let uploadedGeminiFile = null;
  let activeKeyUsed = keyPlans[0].key;
  let succeeded = false;
  let activeMeetingId = meetingId;

  if (!activeMeetingId && supabase && !reanalyzeTranscript) {
    activeMeetingId = `mtg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const draftTitle =
      meetingTitle.trim() ||
      `Voice Memo (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;

    console.log('[meeting-notes] inserting row:', activeMeetingId);
    const { error: insertErr } = await supabase.from('meeting_notes').insert({
      id: activeMeetingId,
      user_id: userId || null,
      shared_with: [],
      title: draftTitle,
      created_by: createdBy || 'Team Member',
      duration_seconds: Number(durationSeconds) || 0,
      status: 'processing',
      summary: '⏳ Gemini is transcribing and summarizing this Voice Memo in the background...',
      action_items: [],
      transcript: '',
      audio_url: audioUrl,
      storage_path: storagePath
    });
    if (insertErr) console.error('[meeting-notes] insert error:', insertErr.message);
  }

  try {
    let rawBuffer = null;
    let cleanMime = 'audio/webm';

    if (!reanalyzeTranscript && audioUrl) {
      console.log('[meeting-notes] fetching audioUrl:', audioUrl);
      const audioRes = await fetch(audioUrl, { signal: AbortSignal.timeout(30000) });
      if (!audioRes.ok) {
        throw new Error(`Could not fetch uploaded audio (${audioRes.status}).`);
      }
      rawBuffer = Buffer.from(await audioRes.arrayBuffer());
      cleanMime = (mimeType || audioRes.headers.get('content-type') || 'audio/webm').split(';')[0].trim();
      console.log('[meeting-notes] fetched bytes:', rawBuffer.byteLength, 'mime:', cleanMime);
    }

    const memberListStr = teamMembers.length > 0 ? teamMembers.join(', ') : 'None provided';
    const companyListStr = companies.length > 0 ? companies.join(', ') : 'None provided';

    const promptText = `You are a thorough, detail-oriented executive operations assistant taking comprehensive meeting notes for a property & operations team using Tasky.
Today's date is ${todayDate}.
${meetingTitle ? `Meeting Title Hint: "${meetingTitle}"` : ''}

Known Team Members: ${memberListStr}
Known Companies: ${companyListStr}

CRITICAL COMPLETENESS INSTRUCTIONS:
- Analyze the ENTIRE meeting from the very first minute through the final second—do NOT stop summarizing or extracting tasks after the opening topics.
- Be thorough, detailed, and specific. Never write vague 2-bullet summaries. Capture every topic discussed, every decision made, every blocker/constraint raised, and every operational detail.
- Be AGGRESSIVE and EXHAUSTIVE with action items: extract EVERY concrete task, follow-up, reminder, phone call, purchase, photo/inspection requirement, schedule adjustment, SOP update, or check-in mentioned anywhere in the conversation—even small or passing commitments. If someone says "I'll look into X", "we need to check Y", "make sure Z happens", or "let's follow up on W", create a dedicated action item for it.

Return a JSON object with:
1. "suggested_title": A concise, clear meeting title (keep the hint if provided and accurate, otherwise generate one reflecting the main topics).
2. "summary": A thorough, well-structured, multi-point chronological summary covering ALL topics discussed across the entire meeting (beginning, middle, and end). Group by topic or chronological flow using clear bullet points ("• ") with specific names, properties, numbers, and decisions, separated by blank lines for easy scanning. Aim for 6–15 detailed bullets depending on meeting length.
3. "action_items": An exhaustive array of every actionable follow-up task, purchase, check-in, or appointment mentioned anywhere in the meeting. For each item:
   - "title": Clear, specific, action-oriented task title.
   - "description": Detailed context, quantities, property/unit names, and specific instructions mentioned in the meeting so the assignee has full context without re-listening.
   - "suggested_assignee": Exact name from Known Team Members if mentioned or clearly implied, otherwise "" (empty string).
   - "suggested_company": Exact name from Known Companies if mentioned or clearly implied, otherwise "" (empty string).
   - "priority": "High" if urgent, deadline-driven, or flagged as important, otherwise "Standard".
   - "suggested_date": YYYY-MM-DD deadline or target date if mentioned (relative to ${todayDate}), otherwise "${todayDate}".
   - "suggested_time": If a specific start time or appointment time is mentioned (e.g., "1:00 PM", "9:30 AM"), return it in 24-hour "HH:MM" format (e.g., "13:00", "09:30"). Otherwise return "" (empty string).
4. "transcript": ${
      reanalyzeTranscript
        ? 'Return the clean, speaker-formatted transcript provided below without omitting any lines.'
        : `A clean, accurate verbatim transcript of the entire meeting from start to finish. CRITICAL FORMATTING RULE: Put the full speaker name followed by a colon on the SAME line as the start of their speech, and separate each speaker turn with a blank line (\\n\\n), like:
Adrian R.: [what they said]

Alex M.: [what they said]

Never put the speaker's name on a separate line from their dialogue. Use Known Team Members' names when identifiable, otherwise "Speaker 1:", "Speaker 2:", etc.`
    }`;

    let geminiData = null;
    let modelUsed = '';
    let lastError = '';
    let freeEscalationReason = '';

    for (const plan of keyPlans) {
      if (deadline - Date.now() < 20000) {
        console.warn(`[meeting-notes] skipping ${plan.tierLabel} tier — low remaining time budget`);
        break;
      }

      const currentKey = plan.key;
      activeKeyUsed = currentKey;
      uploadedGeminiFile = null;
      let contentPart;

      if (reanalyzeTranscript) {
        contentPart = {
          text: `FULL MEETING TRANSCRIPT TO ANALYZE:\n\n${existingTranscript}`
        };
      } else if (rawBuffer.byteLength > 2 * 1024 * 1024) {
        console.log(`[meeting-notes] uploading to Gemini Files API (${plan.tierLabel})...`);
        uploadedGeminiFile = await uploadToGeminiFilesApi(
          rawBuffer,
          cleanMime,
          meetingTitle || `meeting-${Date.now()}`,
          currentKey
        );
        contentPart = {
          fileData: {
            mimeType: uploadedGeminiFile.mimeType || cleanMime,
            fileUri: uploadedGeminiFile.uri
          }
        };
      } else {
        contentPart = {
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
            parts: [{ text: promptText }, contentPart]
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

      for (let attempt = 0; attempt < plan.retryDelays.length; attempt++) {
        const waitMs = plan.retryDelays[attempt];
        const remainingBeforeWait = deadline - Date.now();

        if (waitMs > 0) {
          if (remainingBeforeWait < waitMs + 30000) {
            console.warn(`[meeting-notes] skipping ${waitMs}ms retry sleep to preserve time budget`);
            break;
          }
          await sleep(waitMs);
        }

        let sawNotFound = false;

        for (const model of plan.models) {
          const remainingMs = deadline - Date.now();
          if (remainingMs < 15000) {
            console.warn('[meeting-notes] time budget nearly exhausted, stopping model loop');
            break;
          }
          const requestTimeoutMs = Math.min(PER_MODEL_MAX_TIMEOUT_MS, remainingMs - 10000);

          try {
            console.log(`[meeting-notes] trying ${model} (${plan.tierLabel}, timeout ${Math.round(requestTimeoutMs / 1000)}s)`);
            const apiRes = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${currentKey}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(requestBody),
                signal: AbortSignal.timeout(requestTimeoutMs)
              }
            );

            const json = await apiRes.json();
            if (apiRes.ok) {
              geminiData = json;
              const suffix = plan.tierLabel === 'paid' && freeEscalationReason
                ? `paid • ${freeEscalationReason}`
                : plan.tierLabel;
              modelUsed = `${model} (${suffix})`;
              console.log(`[meeting-notes] success with ${modelUsed}`);
              break;
            }
            if (apiRes.status === 404) sawNotFound = true;
            lastError = `${model} HTTP ${apiRes.status}: ${json.error?.message || 'failed'}`;
            console.warn('[meeting-notes] model failed:', lastError);
            if (plan.tierLabel === 'free') {
              freeEscalationReason = `free ${apiRes.status}`;
            }
          } catch (err) {
            lastError = `${model} network error: ${err.message}`;
            console.warn('[meeting-notes] model error:', lastError);
            if (plan.tierLabel === 'free') {
              freeEscalationReason = 'free timeout';
            }
          }
        }

        if (!geminiData && sawNotFound && attempt === 0 && deadline - Date.now() > 25000) {
          const discovered = await discoverAvailableModels(currentKey, true);
          for (const model of discovered) {
            if (plan.models.includes(model)) continue;
            const remainingMs = deadline - Date.now();
            if (remainingMs < 15000) break;
            const requestTimeoutMs = Math.min(PER_MODEL_MAX_TIMEOUT_MS, remainingMs - 10000);

            try {
              console.log(`[meeting-notes] trying discovered ${model} (${plan.tierLabel}, timeout ${Math.round(requestTimeoutMs / 1000)}s)`);
              const apiRes = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${currentKey}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(requestBody),
                  signal: AbortSignal.timeout(requestTimeoutMs)
                }
              );

              const json = await apiRes.json();
              if (apiRes.ok) {
                geminiData = json;
                modelUsed = `${model} (${plan.tierLabel})`;
                console.log(`[meeting-notes] success with discovered ${modelUsed}`);
                break;
              }
            } catch (err) {
              console.warn(`[meeting-notes] discovered ${model} error:`, err.message);
            }
          }
        }

        if (geminiData) break;
      }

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
    const finalTranscript = reanalyzeTranscript
      ? formatSpeakerTurns(existingTranscript)
      : formatSpeakerTurns(parsed.transcript || '');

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
      created: false,
      model_used: modelUsed
    }));

    if (supabase && activeMeetingId) {
      await supabase
        .from('meeting_notes')
        .update({
          title: finalTitle,
          status: 'completed',
          summary: finalSummary,
          action_items: formattedActions,
          transcript: finalTranscript,
          model_used: modelUsed,
          audio_url: null,
          storage_path: null
        })
        .eq('id', activeMeetingId);
    }

    succeeded = true;

    if (createdBy && !reanalyzeTranscript) {
      await notifyMeetingReady(supabase, createdBy, finalTitle, formattedActions.length, false);
    }

    return res.status(200).json({
      success: true,
      suggestedTitle: finalTitle,
      summary: finalSummary,
      actionItems: formattedActions,
      transcript: finalTranscript,
      modelUsed
    });
  } catch (err) {
    console.error('[meeting-notes] API Error:', err);

    if (supabase && activeMeetingId && !reanalyzeTranscript) {
      try {
        await supabase
          .from('meeting_notes')
          .update({
            status: 'failed',
            summary: `⚠️ Processing error: ${err.message}`
          })
          .eq('id', activeMeetingId);
      } catch {
        // ignore update errors
      }
    }

    if (createdBy && !reanalyzeTranscript) {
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
    if (succeeded && storagePath) {
      if (storagePath.startsWith('temp-meetings/')) {
        fetch('https://tasky-api.alejandro30425.workers.dev/delete-temp-audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: storagePath })
        }).catch(() => {});
      } else if (supabase) {
        supabase.storage.from('task-proofs').remove([storagePath]).catch(() => {});
      }
    }
  }
}
