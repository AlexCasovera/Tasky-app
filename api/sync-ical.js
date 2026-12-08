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

function hhmmToMinutes(hhmm, fallbackMins = 900) {
  if (!hhmm || !hhmm.includes(':')) return fallbackMins;
  const [h, m] = hhmm.split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return fallbackMins;
  return h * 60 + m;
}

function minutesToHhmm(totalMins) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMins)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function format12Hour(hhmm) {
  if (!hhmm || !hhmm.includes(':')) return hhmm || '';
  const [h, m] = hhmm.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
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

  if (req.method === 'OPTIONS') return res.status(200).end();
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

    const propertyById = new Map((properties || []).map(p => [String(p.id), p]));
    const propertyByName = new Map((properties || []).map(p => [p.name, p]));

    const resolveTemplate = (tplId, tplTitle) => {
      const cleanTitle = (tplTitle || '').trim();
      return (
        (templates || []).find(t => tplId && String(t.id) === String(tplId)) ||
        (templates || []).find(t => cleanTitle && (t.name || '').trim() === cleanTitle) ||
        (templates || []).find(t => cleanTitle && (t.title || '').trim() === cleanTitle) ||
        null
      );
    };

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

      const parentProp =
        (unit.property_id && propertyById.get(String(unit.property_id))) ||
        propertyByName.get(unit.property_name) ||
        null;

      const turnoverManager = (parentProp?.turnover_manager || '').trim();
      if (!turnoverManager) {
        warnings.push(`${unit.property_name}: Assign a Turnover Clean Manager before syncing.`);
        continue;
      }

      // Enforce link cutover date: never import or overwrite anything prior to today or sync_start_date
      const unitSyncStart = unit.sync_start_date ? String(unit.sync_start_date).slice(0, 10) : '';
      const cutoverDate = unitSyncStart && unitSyncStart > todayStr ? unitSyncStart : todayStr;

      const defaultCheckinTime = (parentProp?.default_checkin_time || '15:00').trim();

      // Use this unit's Individual Room Timeline if enabled; otherwise use the Property Master Timeline
      const propMasterStages = Array.isArray(parentProp?.workflow_stages) ? parentProp.workflow_stages : [];
      const unitCustomStages = Array.isArray(unit.workflow_stages) ? unit.workflow_stages : [];
      const effectiveStages = unit.use_custom_workflow ? unitCustomStages : propMasterStages;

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

      // --- RESOLVE CHECK-OUT TEMPLATE (Stage 1 of Effective Workflow, or Unit's Fallback Check-Out Template) ---
      const stage1 = effectiveStages.length > 0 ? effectiveStages[0] : null;
      const checkoutTpl = stage1
        ? resolveTemplate(stage1.templateId, stage1.templateTitle)
        : resolveTemplate(unit.default_template_id, unit.default_template_title || 'Clean QC');

      const checkoutTplLabel = (
        checkoutTpl?.name ||
        stage1?.templateTitle ||
        (unit.default_template_title || 'Clean QC').replace(/\s*-\s*$/, '') ||
        'Clean QC'
      ).trim();

      const checkoutPrefix = (checkoutTpl?.title || '').trim();
      const hasCheckoutPrefix =
        checkoutPrefix.length > 0 &&
        checkoutPrefix.replace(/\s*-\s*$/, '').toLowerCase() !== checkoutTplLabel.toLowerCase();

      const checkoutCompany = checkoutTpl?.company || unit.default_company || 'Casovera';
      const checkoutDesc =
        checkoutTpl?.description ||
        `Automated checkout task for ${unit.property_name} — ${unit.unit_name}.`;

      const checkoutChecklist = Array.isArray(checkoutTpl?.checklist)
        ? checkoutTpl.checklist.map(item => ({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            text: typeof item === 'string' ? item : item.text || '',
            completedDates: []
          }))
        : [];

      const checkoutStart = checkoutTpl?.start_time ? checkoutTpl.start_time.substring(0, 5) : '11:00';
      const checkoutEnd = checkoutTpl?.end_time ? checkoutTpl.end_time.substring(0, 5) : '15:00';
      const checkoutStartHr = checkoutTpl?.start_hour ?? 11;
      const checkoutDur = checkoutTpl?.duration ?? 4;
      const checkoutTimeLabel =
        checkoutTpl?.time_label && checkoutTpl.time_label !== 'All-Day'
          ? checkoutTpl.time_label
          : `${format12Hour(checkoutStart)} - ${format12Hour(checkoutEnd)}`;

      // --- RESOLVE OPTIONAL CHECK-IN PREP TEMPLATE ---
      const hasCheckinSlot = Boolean(
        unit.checkin_template_id || (unit.checkin_template_title && unit.checkin_template_title !== 'None')
      );
      const checkinTpl = hasCheckinSlot
        ? resolveTemplate(unit.checkin_template_id, unit.checkin_template_title)
        : null;

      const { data: existingTasks } = await supabase
        .from('tasks')
        .select('*')
        .eq('ical_unit_id', unit.id)
        .is('deleted_at', null);

      const existingByUid = new Map((existingTasks || []).map(t => [t.ical_uid, t]));
      const activeFeedUids = new Set();

      for (const resv of guestReservations) {
        // 1. CHECK-OUT / TURNOVER TASK (DTEND) — strictly on or after cutoverDate
        if (resv.checkOutDate >= cutoverDate && resv.checkOutDate <= maxDateStr) {
          const legacyUid = `${unit.id}::${resv.uid}`;
          const checkoutUid = `${unit.id}::${resv.uid}::checkout`;
          const existing = existingByUid.get(checkoutUid) || existingByUid.get(legacyUid);
          const effectiveUid = existing ? existing.ical_uid : checkoutUid;
          activeFeedUids.add(effectiveUid);

          const fullTaskTitle = hasCheckoutPrefix
            ? `${checkoutPrefix} ${unit.unit_name} - ${resv.summary}`.replace(/\s+/g, ' ').trim()
            : `${unit.unit_name} - ${resv.summary}`.replace(/\s+/g, ' ').trim();

          const isSameDayTurn = checkInDatesSet.has(resv.checkOutDate);
          const priority = isSameDayTurn ? 'High' : 'Routine';
          const turnTag = isSameDayTurn
            ? `🔥 SAME-DAY TURNOVER (Next Check-in at ${format12Hour(defaultCheckinTime)})`
            : 'Standard Turnover';

          if (!existing) {
            const newTaskId = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
            const newTaskPayload = {
              id: newTaskId,
              title: fullTaskTitle,
              description: `${checkoutDesc}\n\n📅 Guest Checkout: ${resv.summary} (${resv.checkInDate} → ${resv.checkOutDate}) • ${turnTag}`,
              company: checkoutCompany,
              template_name: checkoutTplLabel,
              assignees: [turnoverManager],
              date: resv.checkOutDate,
              date_scheduled: resv.checkOutDate,
              start_time: checkoutStart,
              end_time: checkoutEnd,
              start_hour: checkoutStartHr,
              duration: checkoutDur,
              time_label: checkoutTimeLabel,
              priority,
              type: 'timed',
              task_type: 'turnover',
              status: 'pending',
              require_checklist: Boolean(checkoutTpl?.require_checklist ?? checkoutChecklist.length > 0),
              checklist: checkoutChecklist,
              requires_photo: Boolean(checkoutTpl?.requires_photo ?? false),
              requires_comment: Boolean(checkoutTpl?.requires_comment ?? false),
              allow_deadline_change: true,
              recurrence_type: 'once',
              active_days: [],
              cadence_days: 14,
              notify_on_complete: true,
              notify_on_comment: true,
              notify_on_deadline_change: true,
              notify_on_task_created: true,
              comments: [
                `🤖 Auto-created from iCal (${unit.property_name} — ${unit.unit_name}) for ${resv.summary} checkout • Assigned to ${turnoverManager}` +
                (effectiveStages.length > 1 ? ` • Workflow Stage 1 of ${effectiveStages.length}` : '')
              ],
              chained_steps: [],
              completed_dates: [],
              exception_dates: [],
              in_progress_dates: [],
              paused_dates: [],
              created_by: 'iCal Sync',
              is_overdue: false,
              overdue_notified: false,
              is_long_term: false,
              property_id: parentProp ? String(parentProp.id) : null,
              property_name: unit.property_name,
              unit_name: unit.unit_name,
              require_ai_qc: Boolean(checkoutTpl?.require_ai_qc ?? false),
              ai_qc_status: checkoutTpl?.require_ai_qc ? 'pending' : 'none',
              ai_qc_results: {},
              workflow_stage_index: 0,
              workflow_stages: effectiveStages,
              same_day_checkin_time: isSameDayTurn ? defaultCheckinTime : null,
              ical_uid: checkoutUid,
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
          } else if (existing.status !== 'completed' && existing.date >= cutoverDate) {
            const needsAssigneeBackfill = !Array.isArray(existing.assignees) || existing.assignees.length === 0;
            const dateOrPriorityChanged = existing.date !== resv.checkOutDate || existing.priority !== priority;
            const titleOrTagChanged =
              existing.title !== fullTaskTitle ||
              (existing.template_name || '') !== checkoutTplLabel ||
              existing.company !== checkoutCompany ||
              (existing.same_day_checkin_time || null) !== (isSameDayTurn ? defaultCheckinTime : null);

            if (dateOrPriorityChanged || needsAssigneeBackfill || titleOrTagChanged) {
              const oldDate = existing.date;
              const nextAssignees = needsAssigneeBackfill ? [turnoverManager] : existing.assignees;
              const syncNote = dateOrPriorityChanged
                ? `🔄 iCal Sync updated checkout from ${oldDate} to ${resv.checkOutDate} (${turnTag})`
                : titleOrTagChanged
                ? `🏷️ iCal Sync updated details for "${fullTaskTitle}" (${checkoutTplLabel})`
                : `👤 Auto-assigned to Turnover Clean Manager ${turnoverManager}`;

              await supabase
                .from('tasks')
                .update({
                  title: fullTaskTitle,
                  company: checkoutCompany,
                  template_name: checkoutTplLabel,
                  date: resv.checkOutDate,
                  date_scheduled: resv.checkOutDate,
                  priority,
                  assignees: nextAssignees,
                  task_type: 'turnover',
                  property_id: parentProp ? String(parentProp.id) : null,
                  workflow_stages: effectiveStages,
                  same_day_checkin_time: isSameDayTurn ? defaultCheckinTime : null,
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
              }
            }
          }
        }

        // 2. PRE-ARRIVAL CHECK-IN TASK (DTSTART) — strictly on or after cutoverDate
        if (checkinTpl && resv.checkInDate >= cutoverDate && resv.checkInDate <= maxDateStr) {
          const checkinUid = `${unit.id}::${resv.uid}::checkin`;
          activeFeedUids.add(checkinUid);

          const checkinTplLabel = (checkinTpl.name || unit.checkin_template_title || 'Check-In Prep').trim();
          const checkinPrefix = (checkinTpl.title || '').trim();
          const hasCheckinPrefix =
            checkinPrefix.length > 0 &&
            checkinPrefix.replace(/\s*-\s*$/, '').toLowerCase() !== checkinTplLabel.toLowerCase();

          const fullCheckinTitle = hasCheckinPrefix
            ? `${checkinPrefix} ${unit.unit_name} - ${resv.summary}`.replace(/\s+/g, ' ').trim()
            : `${unit.unit_name} - ${resv.summary}`.replace(/\s+/g, ' ').trim();

          const checkinAssignees =
            Array.isArray(checkinTpl.assignees) && checkinTpl.assignees.length > 0
              ? checkinTpl.assignees
              : [turnoverManager];

          const offsetMins = Number(unit.checkin_offset_minutes ?? 60);
          const ciEndMins = hhmmToMinutes(defaultCheckinTime, 15 * 60);
          let ciStart;
          let ciEnd;
          let ciStartHr;
          let ciDur;
          let ciTimeLabel;

          if (offsetMins === -1 && checkinTpl.start_time && checkinTpl.end_time) {
            ciStart = checkinTpl.start_time.substring(0, 5);
            ciEnd = checkinTpl.end_time.substring(0, 5);
            ciStartHr = checkinTpl.start_hour ?? hhmmToMinutes(ciStart, 14 * 60) / 60;
            ciDur = checkinTpl.duration ?? 1;
            ciTimeLabel = checkinTpl.time_label || `${format12Hour(ciStart)} - ${format12Hour(ciEnd)}`;
          } else {
            const safeOffset = offsetMins > 0 ? offsetMins : 60;
            const ciStartMins = Math.max(0, ciEndMins - safeOffset);
            ciStart = minutesToHhmm(ciStartMins);
            ciEnd = minutesToHhmm(ciEndMins);
            ciStartHr = ciStartMins / 60;
            ciDur = Math.max(0.5, safeOffset / 60);
            ciTimeLabel = `${format12Hour(ciStart)} - ${format12Hour(ciEnd)}`;
          }

          const ciChecklist = Array.isArray(checkinTpl.checklist)
            ? checkinTpl.checklist.map(item => ({
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                text: typeof item === 'string' ? item : item.text || '',
                completedDates: []
              }))
            : [];

          const existingCi = existingByUid.get(checkinUid);
          if (!existingCi) {
            const newCiId = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
            const ciPayload = {
              id: newCiId,
              title: fullCheckinTitle,
              description: `${checkinTpl.description || `Pre-arrival check-in prep for ${unit.property_name} — ${unit.unit_name}.`}\n\n🛎️ Guest Arrival: ${resv.summary} (${resv.checkInDate} at ${format12Hour(defaultCheckinTime)})`,
              company: checkinTpl.company || checkoutCompany,
              template_name: checkinTplLabel,
              assignees: checkinAssignees,
              date: resv.checkInDate,
              date_scheduled: resv.checkInDate,
              start_time: ciStart,
              end_time: ciEnd,
              start_hour: ciStartHr,
              duration: ciDur,
              time_label: ciTimeLabel,
              priority: checkinTpl.priority || 'Routine',
              type: 'timed',
              task_type: 'checkin',
              status: 'pending',
              require_checklist: Boolean(checkinTpl.require_checklist ?? ciChecklist.length > 0),
              checklist: ciChecklist,
              requires_photo: Boolean(checkinTpl.requires_photo ?? false),
              requires_comment: Boolean(checkinTpl.requires_comment ?? false),
              allow_deadline_change: true,
              recurrence_type: 'once',
              active_days: [],
              cadence_days: 14,
              notify_on_complete: true,
              notify_on_comment: true,
              notify_on_deadline_change: true,
              notify_on_task_created: true,
              comments: [`🛎️ Auto-created Check-In Prep from iCal (${unit.property_name} — ${unit.unit_name}) for ${resv.summary} arrival (${ciTimeLabel})`],
              chained_steps: [],
              completed_dates: [],
              exception_dates: [],
              in_progress_dates: [],
              paused_dates: [],
              created_by: 'iCal Sync',
              is_overdue: false,
              overdue_notified: false,
              is_long_term: false,
              property_id: parentProp ? String(parentProp.id) : null,
              property_name: unit.property_name,
              unit_name: unit.unit_name,
              require_ai_qc: Boolean(checkinTpl.require_ai_qc ?? false),
              ai_qc_status: checkinTpl.require_ai_qc ? 'pending' : 'none',
              ai_qc_results: {},
              ical_uid: checkinUid,
              ical_unit_id: unit.id
            };

            const { error: ciErr } = await supabase.from('tasks').insert(ciPayload);
            if (!ciErr) createdCount++;
          } else if (
            existingCi.status !== 'completed' &&
            existingCi.date >= cutoverDate &&
            (existingCi.date !== resv.checkInDate ||
              existingCi.start_time !== ciStart ||
              existingCi.end_time !== ciEnd ||
              existingCi.title !== fullCheckinTitle)
          ) {
            await supabase
              .from('tasks')
              .update({
                title: fullCheckinTitle,
                date: resv.checkInDate,
                date_scheduled: resv.checkInDate,
                start_time: ciStart,
                end_time: ciEnd,
                start_hour: ciStartHr,
                duration: ciDur,
                time_label: ciTimeLabel,
                comments: [...(existingCi.comments || []), `🔄 iCal Sync updated check-in prep to ${resv.checkInDate} (${ciTimeLabel})`]
              })
              .eq('id', existingCi.id);
            updatedCount++;
          }
        }
      }

      // Auto-cancel uncompleted tasks strictly on or after cutoverDate whose reservation disappeared or was blocked
      for (const existing of existingTasks || []) {
        if (
          existing.status !== 'completed' &&
          existing.date >= cutoverDate &&
          existing.date <= maxDateStr &&
          !activeFeedUids.has(existing.ical_uid)
        ) {
          await supabase.from('tasks').delete().eq('id', existing.id);
          cancelledCount++;

          await notifyUser(
            supabase,
            turnoverManager,
            'delete',
            `🚫 Reservation Cancelled: "${existing.title}" on ${existing.date} was removed from the calendar.`,
            '🚫 Guest Cancellation — Task Removed',
            `${unit.unit_name} (${existing.date}) cancelled and removed from schedule.`,
            null,
            null
          );
        }
      }

      unitSummaries.push({
        unit: unit.unit_name,
        cutoverDate,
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