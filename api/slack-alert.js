// api/slack-alert.js
import { createClient } from '@supabase/supabase-js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const slackToken = process.env.SLACK_BOT_TOKEN;
  if (!slackToken) {
    return res.status(200).json({ skipped: true, reason: 'SLACK_BOT_TOKEN not set' });
  }

  const { targetMemberName, message } = req.body || {};
  if (!targetMemberName || !message) {
    return res.status(400).json({ error: 'targetMemberName and message are required' });
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL || 'https://pjnuhzdzvxojudkfnofh.supabase.co';
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    'sb_publishable_PBUZMbHEPkkpjDoDd7m18g_C_6c3cZW';

  const supabase = createClient(supabaseUrl, supabaseKey);

  try {
    const { data: profile } = await supabase
      .from('profiles')
      .select('slack_user_id')
      .eq('name', targetMemberName)
      .single();

    const slackUserId = (profile?.slack_user_id || '').trim();
    if (!slackUserId) {
      return res.status(200).json({ skipped: true, reason: 'No Slack User ID for manager' });
    }

    const slackRes = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${slackToken}`
      },
      body: JSON.stringify({
        channel: slackUserId,
        text: message,
        mrkdwn: true
      })
    });

    const slackData = await slackRes.json();
    if (!slackData.ok) {
      throw new Error(slackData.error || 'Slack API error');
    }

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('Slack Alert Error:', err);
    return res.status(500).json({ error: err.message });
  }
}