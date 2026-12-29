// api/eod-report.js
import { createClient } from '@supabase/supabase-js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL || 'https://pjnuhzdzvxojudkfnofh.supabase.co';
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    'sb_publishable_PBUZMbHEPkkpjDoDd7m18g_C_6c3cZW';

  const slackToken = process.env.SLACK_BOT_TOKEN;
  if (!slackToken) {
    return res.status(500).json({ error: 'SLACK_BOT_TOKEN is not configured on the server.' });
  }

  const supabase = createClient(supabaseUrl, supabaseKey);

  try {
    const isManualTest = req.method === 'POST' && Boolean(req.body?.isTest);
    const body = req.body || {};

    const { data: settings, error: settingsErr } = await supabase
      .from('eod_report_settings')
      .select('*')
      .eq('id', 'default')
      .single();

    if (settingsErr && settingsErr.code !== 'PGRST116') {
      throw settingsErr;
    }

    const enabled = isManualTest ? true : Boolean(settings?.enabled);
    if (!enabled) {
      return res.status(200).json({ success: true, skipped: true, message: 'EOD report is currently disabled.' });
    }

    const channelId = (body.channelId || settings?.slack_channel_id || '').trim();
    if (!channelId) {
      return res.status(400).json({ error: 'No Slack Channel / Group Chat ID configured for the EOD report.' });
    }

    const targetDateStr =
      body.date ||
      new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix' }).format(new Date());

    let includedMembers = Array.isArray(body.includedMembers)
      ? body.includedMembers
      : Array.isArray(settings?.included_members)
      ? settings.included_members
      : [];

    if (includedMembers.length === 0) {
      const { data: profiles } = await supabase.from('profiles').select('name');
      includedMembers = (profiles || []).map(p => p.name).filter(Boolean);
    }

    if (includedMembers.length === 0) {
      return res.status(400).json({ error: 'No employees selected for the EOD report.' });
    }

    const { data: allTasks, error: tasksErr } = await supabase
      .from('tasks')
      .select('id, title, company, status, date, completed_dates, assignees, task_type, ical_unit_id');

    if (tasksErr) throw tasksErr;

    const completedToday = (allTasks || []).filter(t => {
      const compDates = Array.isArray(t.completed_dates) ? t.completed_dates : [];
      if (compDates.includes(targetDateStr)) return true;
      if (t.status === 'completed' && compDates.length === 0 && t.date === targetDateStr) return true;
      return false;
    });

    const [yr, mo, dy] = targetDateStr.split('-').map(Number);
    const displayDateObj = new Date(yr, mo - 1, dy);
    const formattedHeaderDate = !isNaN(displayDateObj.getTime())
      ? displayDateObj.toLocaleDateString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          year: 'numeric'
        })
      : targetDateStr;

    let totalCompletedEntries = 0;
    const employeeSections = includedMembers.map(empName => {
      const empTasks = completedToday.filter(
        t => Array.isArray(t.assignees) && t.assignees.includes(empName)
      );
      totalCompletedEntries += empTasks.length;

      const taskLines =
        empTasks.length > 0
          ? empTasks
              .map(t => {
                const isTurnover = t.task_type === 'turnover' || Boolean(t.ical_unit_id);
                const turnoverTag = isTurnover ? '[Turnover Clean] ' : '';
                const companyTag = (t.company || '').trim();
                return companyTag
                  ? `• ${turnoverTag}${t.title} (${companyTag})`
                  : `• ${turnoverTag}${t.title}`;
              })
              .join('\n')
          : '• _None_';

      return `*${empName}*\nCompleted Tasks:\n${taskLines}`;
    });

    const messageText =
      `📊 *End of Day Report — ${formattedHeaderDate}*\n\n` +
      employeeSections.join('\n\n');

    const slackRes = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${slackToken}`
      },
      body: JSON.stringify({
        channel: channelId,
        text: messageText,
        mrkdwn: true
      })
    });

    const slackData = await slackRes.json();
    if (!slackData.ok) {
      throw new Error(`Slack API error: ${slackData.error || 'Unknown error'}`);
    }

    return res.status(200).json({
      success: true,
      date: targetDateStr,
      employeesIncluded: includedMembers.length,
      totalCompletedEntries
    });
  } catch (err) {
    console.error('EOD Report Error:', err);
    return res.status(500).json({ error: err.message });
  }
}
