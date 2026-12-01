// api/sync-ical.js
import { createClient } from '@supabase/supabase-js';
import webpush from 'web-push';

const VAPID_PUBLIC_KEY =
  process.env.VAPID_PUBLIC_KEY ||
  process.env.VITE_VAPID_PUBLIC_KEY ||
  'BHwkF10ChvQHdkA8haU2qwiLokceGAgQeWqmyE-3R0ZiygmKWXv50YVjCI3TauwJ5OyS47iUsz0wotPEPV8gH_8';

const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@tasky.app';

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

// Regex patterns to catch any variation of blocked, closed, owner, or maintenance dates
const BLOCKED_PATTERNS = [
  /\bblock(ed|s|ing)?\b/i,
  /\bclose(d|s|ing)?\b/i,
  /\bunavailable\b/i,
  /\bnot\s+available\b/i,
  /\bowner(\s+stay)?\b/i,
  /\bmaintenance\b/i,
  /\bhold\b/i,
  /\bout\s+of\s+order\b/i,
  /\bblackout\b/i
];

function isBlockedSummary(summary) {
  if (!summary) return false;
  return BLOCKED_PATTERNS.some(rx => rx.test(summary));
}

function unfoldIcsLines(rawText) {
  return rawText.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
}

function extractLocalDateStr(propLine, timeZone = 'America/Phoenix') {
  if (!propLine) return null;
  const colonIdx = propLine.indexOf(':');
  if (colonIdx === -1) return null;
  const rawVal = propLine.slice(colonIdx + 1).trim();

  if (/^\d{8}$/.test(rawVal)) {
    return `${rawVal.slice(0, 4)}-${rawVal.slice(4, 6)}-${rawVal.slice(6, 8)}`;
  }

  if (/^\d{8}T\d{6}Z$/.test(rawVal)) {
    const iso = `${rawVal.slice(0, 4)}-${rawVal.slice(4, 6)}-${rawVal.slice(6, 8)}T${rawVal.slice(9, 11)}:${rawVal.slice(11, 13)}:${rawVal.slice(13, 15)}Z`;
    const d = new Date(iso);
    if (!isNaN(d.getTime())) {
      return new Intl.DateTimeFormat('en-CA', { timeZone }).format(d);
    }
  }

  if (/^\d{8}T\d{6}$/.test(rawVal)) {
    return `${rawVal.slice(0, 4)}-${rawVal.slice(4, 6)}-${rawVal.slice(6, 8)}`;
  }

  return null;
}

function parseIcsEvents(icsText) {
  const unfolded = unfoldIcsLines(icsText);
  const blocks = unfolded.split('BEGIN:VEVENT').slice(1);
  const events = [];

  for (const block of blocks) {
    const body = block.split('END:VEVENT')[0];
    const lines = body.split('\n').map(l => l.trim()).filter(Boolean);

    let uid = '';
    let summary = '';
    let status = '';
    let dtStartLine = '';
    let dtEndLine = '';

    for (const line of lines) {
      if (line.startsWith('UID:')) uid = line.slice(4).trim();
      else if (line.startsWith('SUMMARY')) {
        const cIdx = line.indexOf(':');
        if (cIdx !== -1) summary = line.slice(cIdx + 1).trim();
      } else if (line.startsWith('STATUS:')) status = line.slice(7).trim().toUpperCase();
      else if (line.startsWith('DTSTART')) dtStartLine = line;
      else if (line.startsWith('DTEND')) dtEndLine = line;
    }

    const checkInDate = extractLocalDateStr(dtStartLine);
    const checkOutDate = extractLocalDateStr(dtEndLine) || checkInDate;

    if (!uid || !checkInDate || !checkOutDate) continue;
    if (status === 'CANCELLED') continue;

    const cleanSummary = (summary || 'Guest Reservation').replace(/\s+/g, ' ').trim();
    const isBlocked = isBlockedSummary(cleanSummary);

    events.push({
      uid,
      summary: cleanSummary,
      checkInDate,
      checkOutDate,
      isBlocked
    });
  }

  return events;
}

async function notifyUser(supabase, targetName, type, bellText, pushTitle, pushBody, taskId = null, taskDate = null) {
  if (!targetName) return;

  await supabase.from('notifications').insert({
    text: bellText,
    type,
    target_type: 'userName',
    target_value: targetName,
    task_id: taskId,
    task_date: taskDate,
    read: false
  });

  if (!VAPID_PRIVATE_KEY) return;

  const { data: profile } = await supabase
    .from('profiles')
    .select('id, push_subscription, push_subscriptions')
    .eq('name', targetName)
    .single();

  if (!profile) return;

  const subsMap = new Map();
  if (Array.isArray(profile.push_subscriptions)) {
    profile.push_subscriptions.forEach(s => { if (s?.endpoint) subsMap.set(s.endpoint, s); });
  }
  if (profile.push_subscription?.endpoint && !subsMap.has(profile.push_subscription.endpoint)) {
    subsMap.set(profile.push_subscription.endpoint, profile.push_subscription);
  }

  const payload = JSON.stringify({ title: pushTitle, body: pushBody, message: pushBody, url: '/' });
  await Promise.allSettled(
    Array.from(subsMap.values()).map(sub => webpush.sendNotification(sub, payload, { TTL: 14400 }))
  );
}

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

  const supabase = createClient(supabaseUrl, supabaseKey);

  try {
    const { unitId } = req.body || req.query || {};

    let unitQuery = supabase
      .from('property_units')
      .select('*')
      .eq('active', true)
      .neq('ical_url', '')
      .not('ical_url', 'is', null);

    if (unitId) {
      unitQuery = unitQuery.eq('id', unitId);
    }

    const [{ data: units, error: unitsErr }, { data: properties }, { data: templates }] = await Promise.all([
      unitQuery,
      supabase.from('properties').select('*'),
      supabase.from('task_templates').select('*')
    ]);

    if (unitsErr) throw unitsErr;

    if (!units || units.length === 0) {
      return res.status(200).json({
        success: true,
        message: 'No active units with iCal URLs configured.',
        created: 0,
        updated: 0,
        cancelled: 0,
        warnings: []
      });
    }

    const propertyManagerMap = new Map(
      (properties || []).map(p => [p.name, (p.turnover_manager || '').trim()])
    );

    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix' }).format(new Date());
    const horizonDate = new Date();
    horizonDate.setDate(horizonDate.getDate() + 60);
    const maxDateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix' }).format(horizonDate);

    let createdCount = 0;
    let updatedCount = 0;
    let cancelledCount = 0;
    const managerNewBookings = new Map();
    const unitSummaries = [];
    const warnings = [];

    for (const unit of units) {
      if (!unit.ical_url || !unit.ical_url.startsWith('http')) continue;

      const turnoverManager = propertyManagerMap.get(unit.property_name) || '';
      if (!turnoverManager) {
        warnings.push(`${unit.property_name}: Assign a Turnover Clean Manager before syncing.`);
        continue;
      }

      const bustUrl = `${unit.ical_url}${unit.ical_url.includes('?') ? '&' : '?'}nocache=${Date.now()}`;
      const icsRes = await fetch(bustUrl, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' }
      });
      if (!icsRes.ok) {
        warnings.push(`${unit.unit_name}: Calendar fetch returned HTTP ${icsRes.status}`);
        continue;
      }

      const icsText = await icsRes.text();
      const allEvents = parseIcsEvents(icsText);

      const guestReservations = allEvents.filter(ev => !ev.isBlocked);
      const checkInDatesSet = new Set(guestReservations.map(ev => ev.checkInDate));

      const rawSelectedTpl = (unit.default_template_title || 'Clean QC').trim();
      const matchedTemplate =
        (templates || []).find(t => String(t.id) === String(unit.default_template_id)) ||
        (templates || []).find(t => (t.name || '').trim() === rawSelectedTpl) ||
        (templates || []).find(t => (t.title || '').trim() === rawSelectedTpl) ||
        null;

      const templateLabel = (
        matchedTemplate?.name ||
        rawSelectedTpl.replace(/\s*-\s*$/, '') ||
        'Clean QC'
      ).trim();

      const customPrefix = (matchedTemplate?.title || '').trim();
      const hasCustomPrefix =
        customPrefix.length > 0 &&
        customPrefix.replace(/\s*-\s*$/, '').toLowerCase() !== templateLabel.toLowerCase();

      const taskCompany = matchedTemplate?.company || unit.default_company || 'Casovera';
      const taskDesc =
        matchedTemplate?.description ||
        matchedTemplate?.desc ||
        `Automated checkout task for ${unit.property_name} — ${unit.unit_name}.`;

      const templateChecklist = Array.isArray(matchedTemplate?.checklist)
        ? matchedTemplate.checklist.map(item => ({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            text: typeof item === 'string' ? item : item.text || '',
            completedDates: []
          }))
        : [];

      const requireChecklist = Boolean(matchedTemplate?.require_checklist ?? matchedTemplate?.requireChecklist ?? templateChecklist.length > 0);
      const requireAiQc = Boolean(matchedTemplate?.require_ai_qc ?? matchedTemplate?.requireAiQc ?? false);

      const { data: existingTasks } = await supabase
        .from('tasks')
        .select('*')
        .eq('ical_unit_id', unit.id);

      const existingByUid = new Map((existingTasks || []).map(t => [t.ical_uid, t]));
      const activeFeedUids = new Set();

      for (const resv of guestReservations) {
        if (resv.checkOutDate < todayStr || resv.checkOutDate > maxDateStr) continue;

        const compositeUid = `${unit.id}::${resv.uid}`;
        activeFeedUids.add(compositeUid);

        // Short, scannable title: "Unit Name - Guest Name" (unless template specifies a distinct custom prefix)
        const fullTaskTitle = hasCustomPrefix
          ? `${customPrefix} ${unit.unit_name} - ${resv.summary}`.replace(/\s+/g, ' ').trim()
          : `${unit.unit_name} - ${resv.summary}`.replace(/\s+/g, ' ').trim();

        const isSameDayTurn = checkInDatesSet.has(resv.checkOutDate);
        const priority = isSameDayTurn ? 'High' : 'Routine';
        const turnTag = isSameDayTurn
          ? '🔥 SAME-DAY TURNOVER (11:00 AM Checkout / 3:00 PM Check-in)'
          : '11:00 AM Checkout';

        const existing = existingByUid.get(compositeUid);

        if (!existing) {
          const newTaskId = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
          const newTaskPayload = {
            id: newTaskId,
            title: fullTaskTitle,
            description: `${taskDesc}\n\n📅 Guest Checkout: ${resv.summary} (${resv.checkInDate} → ${resv.checkOutDate}) • ${turnTag}`,
            company: taskCompany,
            template_name: templateLabel,
            assignees: [turnoverManager],
            date: resv.checkOutDate,
            date_scheduled: resv.checkOutDate,
            start_time: '11:00',
            end_time: '15:00',
            start_hour: 11,
            duration: 4,
            time_label: '11:00 AM - 03:00 PM',
            priority,
            type: 'timed',
            task_type: 'turnover',
            status: 'pending',
            require_checklist: requireChecklist,
            checklist: templateChecklist,
            requires_photo: Boolean(matchedTemplate?.requires_photo ?? matchedTemplate?.requiresPhoto ?? false),
            requires_comment: Boolean(matchedTemplate?.requires_comment ?? matchedTemplate?.requiresComment ?? false),
            allow_deadline_change: true,
            recurrence_type: 'once',
            active_days: [],
            cadence_days: 14,
            notify_on_complete: true,
            notify_on_comment: true,
            notify_on_deadline_change: true,
            notify_on_task_created: true,
            comments: [`🤖 Auto-created from iCal (${unit.property_name} — ${unit.unit_name}) for ${resv.summary} checkout • Assigned to ${turnoverManager}`],
            chained_steps: [],
            completed_dates: [],
            exception_dates: [],
            in_progress_dates: [],
            paused_dates: [],
            created_by: 'iCal Sync',
            is_overdue: false,
            overdue_notified: false,
            is_long_term: false,
            property_name: unit.property_name,
            unit_name: unit.unit_name,
            require_ai_qc: requireAiQc,
            ai_qc_status: requireAiQc ? 'pending' : 'none',
            ai_qc_results: {},
            ical_uid: compositeUid,
            ical_unit_id: unit.id
          };

          const { error: insErr } = await supabase.from('tasks').insert(newTaskPayload);
          if (insErr) {
            warnings.push(`${unit.unit_name} (${resv.checkOutDate}): ${insErr.message}`);
          } else {
            createdCount++;
            const list = managerNewBookings.get(turnoverManager) || [];
            list.push(`${unit.unit_name} — ${resv.summary} (${resv.checkOutDate}${isSameDayTurn ? ' 🔥' : ''})`);
            managerNewBookings.set(turnoverManager, list);
          }
        } else if (existing.status !== 'completed') {
          const needsAssigneeBackfill = !Array.isArray(existing.assignees) || existing.assignees.length === 0;
          const dateOrPriorityChanged = existing.date !== resv.checkOutDate || existing.priority !== priority;
          const titleOrTagChanged =
            existing.title !== fullTaskTitle ||
            (existing.template_name || '') !== templateLabel ||
            existing.company !== taskCompany;

          if (dateOrPriorityChanged || needsAssigneeBackfill || titleOrTagChanged) {
            const oldDate = existing.date;
            const nextAssignees = needsAssigneeBackfill ? [turnoverManager] : existing.assignees;
            const syncNote = dateOrPriorityChanged
              ? `🔄 iCal Sync updated checkout from ${oldDate} to ${resv.checkOutDate} (${turnTag})`
              : titleOrTagChanged
              ? `🏷️ iCal Sync updated title/tags to "${fullTaskTitle}" (${templateLabel})`
              : `👤 Auto-assigned to Turnover Clean Manager ${turnoverManager}`;

            await supabase
              .from('tasks')
              .update({
                title: fullTaskTitle,
                company: taskCompany,
                template_name: templateLabel,
                date: resv.checkOutDate,
                date_scheduled: resv.checkOutDate,
                priority,
                assignees: nextAssignees,
                task_type: 'turnover',
                comments: [...(existing.comments || []), syncNote]
              })
              .eq('id', existing.id);

            updatedCount++;

            if (dateOrPriorityChanged) {
              await notifyUser(
                supabase,
                turnoverManager,
                'schedule',
                `🔄 Turnover Changed: "${fullTaskTitle}" moved ${oldDate} → ${resv.checkOutDate}`,
                '🔄 Turnover Schedule Changed',
                `${unit.unit_name} (${resv.summary}) shifted to ${resv.checkOutDate} (${isSameDayTurn ? 'Same-Day Turn' : 'Standard'}).`,
                existing.id,
                resv.checkOutDate
              );

              for (const cleaner of nextAssignees) {
                if (cleaner !== turnoverManager) {
                  await notifyUser(
                    supabase,
                    cleaner,
                    'schedule',
                    `🔄 Turnover Rescheduled: "${fullTaskTitle}" moved from ${oldDate} to ${resv.checkOutDate}`,
                    '🔄 Assigned Clean Rescheduled',
                    `${fullTaskTitle} moved to ${resv.checkOutDate}.`,
                    existing.id,
                    resv.checkOutDate
                  );
                }
              }
            }
          }
        }
      }

      // Auto-cancel uncompleted future tasks whose reservation disappeared or is now filtered as blocked
      for (const existing of existingTasks || []) {
        if (
          existing.status !== 'completed' &&
          existing.date >= todayStr &&
          existing.date <= maxDateStr &&
          !activeFeedUids.has(existing.ical_uid)
        ) {
          await supabase.from('tasks').delete().eq('id', existing.id);
          cancelledCount++;

          await notifyUser(
            supabase,
            turnoverManager,
            'delete',
            `🚫 Turnover Cancelled: "${existing.title}" on ${existing.date} was removed from the calendar.`,
            '🚫 Guest Cancellation — Clean Removed',
            `${unit.unit_name} (${existing.date}) cancelled and removed from schedule.`,
            null,
            null
          );

          for (const cleaner of existing.assignees || []) {
            if (cleaner !== turnoverManager) {
              await notifyUser(
                supabase,
                cleaner,
                'delete',
                `🚫 Clean Cancelled: "${existing.title}" on ${existing.date} was cancelled by guest.`,
                '🚫 Assigned Clean Cancelled',
                `${existing.title} on ${existing.date} has been cancelled and removed from your queue.`,
                null,
                null
              );
            }
          }
        }
      }

      unitSummaries.push({
        unit: unit.unit_name,
        reservationsFound: guestReservations.length,
        blockedIgnored: allEvents.length - guestReservations.length
      });
    }

    for (const [managerName, items] of managerNewBookings.entries()) {
      const summaryText =
        items.length === 1
          ? `🛏️ New Turnover Assigned: ${items[0]}`
          : `🛏️ ${items.length} New Turnovers Assigned to You: ${items.slice(0, 4).join(', ')}${items.length > 4 ? ` +${items.length - 4} more` : ''}`;

      await notifyUser(
        supabase,
        managerName,
        'new_task',
        summaryText,
        `🛏️ ${items.length} New Turnover${items.length === 1 ? '' : 's'} Assigned`,
        items.slice(0, 3).join(', ') + (items.length > 3 ? ` (+${items.length - 3} more)` : ''),
        null,
        null
      );
    }

    return res.status(200).json({
      success: true,
      created: createdCount,
      updated: updatedCount,
      cancelled: cancelledCount,
      units: unitSummaries,
      warnings
    });
  } catch (err) {
    console.error('iCal Sync Error:', err);
    return res.status(500).json({ error: err.message });
  }
}