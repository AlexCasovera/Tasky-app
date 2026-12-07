// api/meeting-notes.js
import { createClient } from '@supabase/supabase-js';

export const maxDuration = 60;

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
  for (let i = 0; i < 15 && fileMeta.state === 'PROCESSING'; i++) {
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

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not set in Vercel environment variables.' });
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY;

  const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

  const {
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

  try {
    const audioRes = await fetch(audioUrl);
    if (!audioRes.ok) {
      throw new Error(`Could not fetch uploaded audio (${audioRes.status}).`);
    }

    const rawBuffer = Buffer.from(await audioRes.arrayBuffer());
    const cleanMime = (mimeType || audioRes.headers.get('content-type') || 'audio/webm').split(';')[0].trim();

    let audioPart;
    if (rawBuffer.byteLength > 15 * 1024 * 1024) {
      uploadedGeminiFile = await uploadToGeminiFilesApi(
        rawBuffer,
        cleanMime,
        meetingTitle || `meeting-${Date.now()}`,
        geminiKey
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
3. "action_items": An array of concrete, actionable follow-up tasks mentioned in the meeting. For each item:
   - "title": Short, actionable task title.
   - "description": Specific context/details from the meeting needed to complete the task.
   - "suggested_assignee": Exact name from Known Team Members if mentioned or clearly implied, otherwise "" (empty string).
   - "suggested_company": Exact name from Known Companies if mentioned or clearly implied, otherwise "" (empty string).
   - "priority": "High" if urgent/time-sensitive, otherwise "Standard".
   - "suggested_date": YYYY-MM-DD deadline if mentioned (relative to ${todayDate}), otherwise "${todayDate}".
4. "transcript": A clean, accurate verbatim transcript of the entire meeting. CRITICAL FORMATTING RULE: Start every single speaker turn on a brand new line separated by a blank line (\\n\\n), like:
Speaker 1: [what they said]

Speaker 2: [what they said]

Never put multiple speakers on the same line or paragraph. Use actual speaker names if spoken during the meeting, otherwise "Speaker 1:", "Speaker 2:", etc.`;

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
                  suggested_date: { type: 'STRING' }
                },
                required: ['title', 'description', 'suggested_assignee', 'suggested_company', 'priority', 'suggested_date']
              }
            },
            transcript: { type: 'STRING' }
          },
          required: ['suggested_title', 'summary', 'action_items', 'transcript']
        }
      }
    };

    const models = ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
    let geminiData = null;
    let lastError = '';
    let lastStatus = 500;

    for (const model of models) {
      try {
        const apiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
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
        lastStatus = apiRes.status;
        lastError = json.error?.message || `Gemini ${model} failed (${apiRes.status})`;
      } catch (err) {
        lastError = err.message;
      }
    }

    if (!geminiData) {
      return res.status(lastStatus === 429 ? 429 : 503).json({
        error: lastError || 'Gemini meeting analysis failed. Please try again.'
      });
    }

    const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(rawText);

    return res.status(200).json({
      success: true,
      suggestedTitle: parsed.suggested_title || meetingTitle || 'Meeting Notes',
      summary: parsed.summary || '',
      actionItems: Array.isArray(parsed.action_items) ? parsed.action_items : [],
      transcript: parsed.transcript || ''
    });
  } catch (err) {
    console.error('Meeting Notes API Error:', err);
    return res.status(500).json({ error: err.message });
  } finally {
    if (uploadedGeminiFile?.name) {
      fetch(`https://generativelanguage.googleapis.com/v1beta/${uploadedGeminiFile.name}?key=${geminiKey}`, {
        method: 'DELETE'
      }).catch(() => {});
    }
    if (supabase && storagePath) {
      supabase.storage.from('task-proofs').remove([storagePath]).catch(() => {});
    }
  }
}