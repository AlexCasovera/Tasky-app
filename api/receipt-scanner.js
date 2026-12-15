// api/receipt-scanner.js
import { createClient } from '@supabase/supabase-js';

export const maxDuration = 60;

// Lowest/fastest free models first -> stronger free -> paid fallback last
const FREE_LIGHT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-4-hydrogen'
];

const PAID_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-4-carbon'
];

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
          (m.name?.includes('flash') || m.name?.includes('hydrogen')) &&
          !m.name.includes('embedding') &&
          !m.name.includes('tts') &&
          !m.name.includes('image') &&
          !m.name.includes('live')
      )
      .map(m => m.name.replace(/^models\//, ''))
      .slice(0, 3);
  } catch {
    return [];
  }
}

async function sendFailsafeAlert(supabase, uploadedBy, company, errorReason, slackToken) {
  if (!uploadedBy) return;

  const alertText = `⚠️ Receipt Upload Failed (${company}): ${errorReason}. Please re-post manually or retry in Tasky Tools.`;

  if (supabase) {
    await supabase
      .from('notifications')
      .insert({
        text: alertText,
        type: 'deadline',
        target_type: 'userName',
        target_value: uploadedBy,
        read: false
      })
      .catch(() => {});

    if (slackToken) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('slack_user_id')
        .eq('name', uploadedBy)
        .single();

      const slackUserId = (profile?.slack_user_id || '').trim();
      if (slackUserId) {
        await fetch('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            Authorization: `Bearer ${slackToken}`
          },
          body: JSON.stringify({
            channel: slackUserId,
            text: alertText
          })
        }).catch(() => {});
      }
    }
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const freeKey = process.env.GEMINI_FREE_API_KEY;
  const paidKey = process.env.GEMINI_API_KEY;

  const keyPlans = [];
  if (freeKey) keyPlans.push({ key: freeKey, models: FREE_LIGHT_MODELS });
  if (paidKey && paidKey !== freeKey) keyPlans.push({ key: paidKey, models: PAID_FALLBACK_MODELS });

  const slackToken = process.env.SLACK_BOT_TOKEN;
  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY;

  const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

  const {
    company = '',
    channelId = '',
    imageUrl = '',
    filename = 'receipt.jpg',
    uploadedBy = 'Team Member',
    manualTotal = '',
    manualVendor = '',
    manualNote = ''
  } = req.body || {};

  if (!imageUrl || !channelId) {
    return res.status(400).json({ error: 'Missing imageUrl or channelId.' });
  }

  try {
    const imgRes = await fetch(imageUrl);
    if (!imgRes.ok) throw new Error(`Could not fetch receipt image (${imgRes.status}).`);
    const mimeType = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    const imgBuffer = Buffer.from(await imgRes.arrayBuffer());

    let finalTotal = String(manualTotal || '').replace(/[^0-9.]/g, '').trim();
    let finalVendor = String(manualVendor || '').trim();
    let finalNote = String(manualNote || '').trim();

    if (!finalTotal || !finalVendor) {
      if (keyPlans.length === 0) {
        throw new Error('GEMINI_FREE_API_KEY or GEMINI_API_KEY is not configured on the server.');
      }

      const requestBody = {
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Extract receipt details as JSON:
- "total": Final total paid with 2 decimals and NO dollar sign (e.g. "15.00").
- "vendor": Short recognizable store name (e.g. "Circle K", "Ace Hardware").
- "item_note": 1-3 word summary of items bought (e.g. "Fuel", "Caulking"), or "" if unclear.`
              },
              {
                inlineData: {
                  mimeType,
                  data: imgBuffer.toString('base64')
                }
              }
            ]
          }
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              total: { type: 'STRING' },
              vendor: { type: 'STRING' },
              item_note: { type: 'STRING' }
            },
            required: ['total', 'vendor', 'item_note']
          }
        }
      };

      let geminiData = null;
      let lastErr = '';

      for (const plan of keyPlans) {
        const currentKey = plan.key;
        let sawNotFound = false;

        for (const model of plan.models) {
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
            lastErr = json.error?.message || `Gemini ${model} error (${apiRes.status})`;
          } catch (e) {
            lastErr = e.message;
          }
        }

        if (!geminiData && sawNotFound) {
          const discovered = await discoverFlashModels(currentKey);
          for (const model of discovered) {
            if (plan.models.includes(model)) continue;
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

        if (geminiData) break;
      }

      if (!geminiData) {
        throw new Error(lastErr || 'AI could not read receipt (API busy/rate-limited).');
      }

      const parsed = JSON.parse(geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '{}');
      if (!finalTotal) finalTotal = String(parsed.total || '').replace(/[^0-9.]/g, '').trim() || '0.00';
      if (!finalVendor) finalVendor = String(parsed.vendor || '').trim() || 'Unknown Vendor';
      if (!finalNote) finalNote = String(parsed.item_note || '').trim();
    }

    const parts = [`$${finalTotal}`, finalVendor];
    if (finalNote) parts.push(finalNote);
    const caption = `${uploadedBy}: ${parts.join(' - ')}`;

    if (!slackToken) throw new Error('SLACK_BOT_TOKEN is not configured on the server.');

    const initParams = new URLSearchParams({
      filename,
      length: String(imgBuffer.byteLength)
    });

    const initRes = await fetch('https://slack.com/api/files.getUploadURLExternal', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${slackToken}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: initParams.toString()
    });

    const initData = await initRes.json();
    if (!initData.ok) {
      throw new Error(
        initData.error === 'missing_scope'
          ? 'Slack Bot is missing "files:write" scope.'
          : `Slack upload init error: ${initData.error}`
      );
    }

    const putRes = await fetch(initData.upload_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: imgBuffer
    });
    if (!putRes.ok) throw new Error(`Slack binary upload failed (HTTP ${putRes.status}).`);

    const completeRes = await fetch('https://slack.com/api/files.completeUploadExternal', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${slackToken}`,
        'Content-Type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify({
        files: [{ id: initData.file_id, title: filename }],
        channel_id: channelId.trim(),
        initial_comment: caption
      })
    });

    const completeData = await completeRes.json();
    if (!completeData.ok) {
      throw new Error(
        completeData.error === 'not_in_channel' || completeData.error === 'channel_not_found'
          ? `Tasky bot is not invited to channel ${channelId}.`
          : `Slack post error: ${completeData.error}`
      );
    }

    const newRecord = {
      id: `rcpt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      company,
      total_amount: finalTotal,
      vendor: finalVendor,
      item_note: finalNote,
      image_url: imageUrl,
      uploaded_by: uploadedBy,
      slack_channel_id: channelId.trim()
    };

    if (supabase) {
      await supabase.from('receipts').insert(newRecord);
    }

    return res.status(200).json({
      success: true,
      receipt: { ...newRecord, created_at: new Date().toISOString() },
      caption
    });
  } catch (err) {
    console.error('Receipt Background Pipeline Error:', err);
    await sendFailsafeAlert(supabase, uploadedBy, company, err.message, slackToken);
    return res.status(500).json({ error: err.message });
  }
}