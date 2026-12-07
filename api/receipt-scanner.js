// api/receipt-scanner.js
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { mode } = req.body || {};

  // --- MODE 1: GEMINI RECEIPT SCAN ---
  if (mode === 'scan') {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
    }

    const { imageUrl } = req.body || {};
    if (!imageUrl) {
      return res.status(400).json({ error: 'Missing imageUrl.' });
    }

    try {
      const imgRes = await fetch(imageUrl);
      if (!imgRes.ok) throw new Error(`Failed to fetch receipt image (${imgRes.status}).`);
      const mimeType = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
      const base64Data = Buffer.from(await imgRes.arrayBuffer()).toString('base64');

      const requestBody = {
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Extract the purchase details from this receipt photo.
Return JSON with:
- "total": The final total amount paid as a plain number string with 2 decimals and NO dollar sign (e.g. "15.00" or "151.38").
- "vendor": The concise, recognizable store or business name (e.g. "Ace Hardware", "Home Depot", "Bonnie Brae Cleaners").
- "item_note": A very short 1-4 word summary of what was bought if clearly visible on the receipt (e.g. "Caulking", "Cleaning Supplies", "Dry Cleaning"), or "" if no line items are listed.`
              },
              {
                inlineData: {
                  mimeType,
                  data: base64Data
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

      const models = ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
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
          error: lastError || 'Receipt scan failed. Please retry.'
        });
      }

      const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
      const parsed = JSON.parse(rawText);

      return res.status(200).json({
        success: true,
        total: String(parsed.total || '').replace(/[^0-9.]/g, ''),
        vendor: String(parsed.vendor || '').trim(),
        itemNote: String(parsed.item_note || '').trim()
      });
    } catch (err) {
      console.error('Receipt Scan Error:', err);
      return res.status(500).json({ error: err.message });
    }
  }

  // --- MODE 2: NATIVE SLACK FILE UPLOAD ---
  if (mode === 'upload') {
    const slackToken = process.env.SLACK_BOT_TOKEN;
    if (!slackToken) {
      return res.status(500).json({ error: 'SLACK_BOT_TOKEN is not configured on the server.' });
    }

    const { channelId, caption, imageUrl, filename = 'receipt.jpg' } = req.body || {};
    if (!channelId || !imageUrl) {
      return res.status(400).json({ error: 'Missing channelId or imageUrl.' });
    }

    try {
      const imgRes = await fetch(imageUrl);
      if (!imgRes.ok) throw new Error(`Could not fetch receipt image (${imgRes.status}).`);
      const imgBuffer = Buffer.from(await imgRes.arrayBuffer());

      // Step 1: Request external upload URL from Slack
      const params = new URLSearchParams({
        filename,
        length: String(imgBuffer.byteLength)
      });

      const initRes = await fetch('https://slack.com/api/files.getUploadURLExternal', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${slackToken}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: params.toString()
      });

      const initData = await initRes.json();
      if (!initData.ok) {
        if (initData.error === 'missing_scope') {
          throw new Error(
            'Slack Bot is missing the "files:write" scope. Add "files:write" under OAuth & Permissions in your Slack App and reinstall it to your workspace.'
          );
        }
        throw new Error(`Slack upload init error: ${initData.error}`);
      }

      // Step 2: Upload raw image bytes to Slack's upload_url
      const putRes = await fetch(initData.upload_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: imgBuffer
      });

      if (!putRes.ok) {
        throw new Error(`Slack binary upload failed (HTTP ${putRes.status}).`);
      }

      // Step 3: Complete upload & post to target channel with formatted caption
      const completeRes = await fetch('https://slack.com/api/files.completeUploadExternal', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${slackToken}`,
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify({
          files: [{ id: initData.file_id, title: filename }],
          channel_id: channelId.trim(),
          initial_comment: caption || ''
        })
      });

      const completeData = await completeRes.json();
      if (!completeData.ok) {
        if (completeData.error === 'not_in_channel' || completeData.error === 'channel_not_found') {
          throw new Error(
            `Tasky bot is not in channel ${channelId}. Open that Slack channel and invite your Tasky bot first.`
          );
        }
        throw new Error(`Slack complete upload error: ${completeData.error}`);
      }

      return res.status(200).json({ success: true, fileId: initData.file_id });
    } catch (err) {
      console.error('Slack Receipt Upload Error:', err);
      return res.status(500).json({ error: err.message });
    }
  }

  return res.status(400).json({ error: 'Invalid mode. Expected "scan" or "upload".' });
}