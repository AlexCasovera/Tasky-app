// src/utils.ts
// @ts-nocheck
import { supabase } from './supabaseClient';

// --- CENTRALIZED BACKEND API ENDPOINT ---
export const API_BASE_URL = 'https://tasky-app-gilt.vercel.app';

// --- STATIC CALENDAR HELPERS ---
export const daysOfWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const minuteSubSlots = [0, 0.25, 0.5, 0.75];

export const formatDateKey = (d) => {
  if (!d || !(d instanceof Date) || isNaN(d.getTime())) return '';
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const addDaysToDateStr = (dateStr, days) => {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  d.setDate(d.getDate() + days);
  return formatDateKey(d);
};

export const getWeekStart = (d) => {
  const temp = new Date(d);
  const day = temp.getDay();
  temp.setDate(temp.getDate() - day);
  return temp;
};

// --- STORAGE HYGIENE HELPERS ---
export const extractTaskProofUrls = (comments = []) => {
  if (!Array.isArray(comments)) return [];
  const urls = [];
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  for (const comment of comments) {
    if (typeof comment !== 'string') continue;
    const matches = comment.match(urlRegex);
    if (matches) urls.push(...matches);
  }
  return [...new Set(urls)];
};

export const deleteStorageUrls = async (urls = []) => {
  if (!Array.isArray(urls) || urls.length === 0) return;
  const marker = '/storage/v1/object/public/task-proofs/';
  const filePaths = urls
    .filter(u => typeof u === 'string' && u.includes(marker))
    .map(u => decodeURIComponent(u.split(marker)[1].split('?')[0]))
    .filter(Boolean);

  if (filePaths.length === 0) return;
  const { error } = await supabase.storage.from('task-proofs').remove([...new Set(filePaths)]);
  if (error) {
    console.warn('Storage cleanup warning:', error.message);
  }
};

// --- NEW SAME-DAY / EMPLOYEE-CREATED TASK PULSE HELPER ---
export const shouldPulseNewTask = (task, currentUserName, userRole) => {
  if (!task || task.status === 'completed' || task.status === 'skipped' || task.deletedAt) return false;
  if (!currentUserName) return false;

  const seenList = Array.isArray(task.seenBy) ? task.seenBy : [];
  if (seenList.includes(currentUserName)) return false;

  const normalizedRole = String(userRole || '').toLowerCase().trim();

  // Admins: pulse ANY task created by an employee regardless of assignee or due date until opened
  if (normalizedRole === 'admin') {
    return String(task.createdByRole || '').toLowerCase().trim() === 'employee';
  }

  // Employees: pulse tasks assigned to them that were created today AND due today
  const assignees = Array.isArray(task.assignees) ? task.assignees : [];
  if (!assignees.includes(currentUserName)) return false;
  if (!task.date || !task.createdAt) return false;

  const todayStr = formatDateKey(new Date());
  const createdLocalStr = formatDateKey(new Date(task.createdAt));
  return Boolean(
    createdLocalStr &&
    createdLocalStr === todayStr &&
    task.date === createdLocalStr
  );
};

// --- RECURRENCE & SCHEDULE ENGINE ---
export const isTaskScheduledOnDay = (task, dayOfWeekStr, dateStr) => {
  if (!task) return false;
  if (task.status === 'skipped') return false;
  if (task.endDate && dateStr > task.endDate) return false;

  if (task.recurrenceType === 'fixed') {
    const rescheduledMap = task.rescheduledDates || {};
    const isRescheduledTarget = Object.values(rescheduledMap).includes(dateStr);
    if (isRescheduledTarget) return true;

    const startDate = task.date;
    if (startDate && dateStr < startDate) return false;
    if (!task.activeDays || !task.activeDays.includes(dayOfWeekStr)) return false;

    const intervalWeeks = Math.max(1, Math.round((task.cadenceDays || 7) / 7));
    if (intervalWeeks > 1 && startDate) {
      const parseDate = (ds) => {
        const [y, m, d] = ds.split('-').map(Number);
        return new Date(y, m - 1, d);
      };
      const sDate = parseDate(startDate);
      const cDate = parseDate(dateStr);

      const sSunday = new Date(sDate);
      sSunday.setDate(sDate.getDate() - sDate.getDay());

      const cSunday = new Date(cDate);
      cSunday.setDate(cDate.getDate() - cDate.getDay());

      const msPerWeek = 7 * 24 * 60 * 60 * 1000;
      const weeksDiff = Math.round((cSunday.getTime() - sSunday.getTime()) / msPerWeek);

      if (weeksDiff % intervalWeeks !== 0) return false;
    }

    return true;
  }
  return task.date === dateStr;
};

export const getMissedDate = (task) => {
  if (!task || task.status === 'skipped') return null;
  if (task.recurrenceType === 'once' || task.recurrenceType === 'completion') return task.date;
  if (task.recurrenceType === 'fixed') {
    const todayStr = formatDateKey(new Date());
    const rescheduledMap = task.rescheduledDates || {};
    const rescheduledTargets = Object.values(rescheduledMap)
      .filter(d => d && d < todayStr && !(task.completedDates || []).includes(d) && !(task.exceptionDates || []).includes(d))
      .sort();

    if (rescheduledTargets.length > 0) {
      return rescheduledTargets[0];
    }

    const maxLookback = Math.max(7, task.cadenceDays || 7);
    for (let i = 1; i <= maxLookback; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const checkDateStr = formatDateKey(d);
      if (rescheduledMap[checkDateStr]) continue;
      if ((task.exceptionDates || []).includes(checkDateStr)) continue;
      const dayOfWeekStr = daysOfWeek[d.getDay()];
      if (isTaskScheduledOnDay(task, dayOfWeekStr, checkDateStr)) {
        return checkDateStr;
      }
    }
  }
  return task.date;
};

export const isTaskPastDue = (task) => {
  if (!task || !task.date || task.date.trim() === '') return false;
  if (task.status === 'completed' || task.status === 'skipped') return false;
  const todayStr = formatDateKey(new Date());

  if (task.recurrenceType === 'once' || task.recurrenceType === 'completion') {
    return task.date < todayStr;
  }

  if (task.recurrenceType === 'fixed') {
    const missedDate = getMissedDate(task);
    if (missedDate && missedDate < todayStr) {
      if (task.completedDates && task.completedDates.includes(missedDate)) return false;
      if (task.exceptionDates && task.exceptionDates.includes(missedDate)) return false;
      return true;
    }
    return false;
  }
  return false;
};

export const isTaskDueToday = (task, instanceDateStr = null) => {
  if (!task || task.status === 'completed' || task.status === 'skipped') return false;
  const todayStr = formatDateKey(new Date());
  const dateToCheck = instanceDateStr || task.date;
  return dateToCheck === todayStr;
};

export const isTaskActiveOnDay = (task, dayOfWeekStr, dateStr) => {
  if (!task) return false;
  if (task.status === 'completed' || task.status === 'skipped') return false;
  if (task.completedDates && task.completedDates.includes(dateStr)) return false;
  if (task.exceptionDates && task.exceptionDates.includes(dateStr)) return false;
  if (task.rescheduledDates && task.rescheduledDates[dateStr]) return false;

  return isTaskScheduledOnDay(task, dayOfWeekStr, dateStr);
};

export const isTaskCompletedOnDay = (task, dateStr) => {
  if (!task) return false;

  if (task.completedDates && task.completedDates.length > 0) {
    if (task.recurrenceType === 'once') {
      return task.completedDates[0] === dateStr;
    }
    return task.completedDates.includes(dateStr);
  }

  return task.status === 'completed' && task.date === dateStr;
};

// --- IMAGE COMPRESSION ENGINE ---
export const compressImage = (file: File, maxWidth: number, maxHeight: number, quality: number): Promise<File> => {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target?.result as string;
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > maxWidth) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          }
        } else {
          if (height > maxHeight) {
            width = Math.round((width * maxHeight) / height);
            height = maxHeight;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob(
          (blob) => {
            if (blob) {
              resolve(new File([blob], file.name, { type: 'image/jpeg', lastModified: Date.now() }));
            } else {
              resolve(file);
            }
          },
          'image/jpeg',
          quality
        );
      };
      img.onerror = () => resolve(file);
    };
    reader.onerror = () => resolve(file);
  });
};

// --- NATIVE VAPID PUSH CONFIGURATION ---
const VAPID_PUBLIC_KEY = "BHwkF10ChvQHdkA8haU2qwiLokceGAgQeWqmyE-3R0ZiygmKWXv50YVjCI3TauwJ5OyS47iUsz0wotPEPV8gH_8";

export function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

const saveSubscriptionToProfile = async (userName: string, subscription: any) => {
  const subJson = typeof subscription?.toJSON === 'function' ? subscription.toJSON() : subscription;
  if (!subJson?.endpoint) return { error: new Error('Invalid push subscription object.') };

  const { data: profile, error: fetchErr } = await supabase
    .from('profiles')
    .select('id, push_subscription, push_subscriptions')
    .eq('name', userName)
    .single();

  if (fetchErr || !profile) {
    return { error: fetchErr || new Error('Profile not found.') };
  }

  let existingList = Array.isArray(profile.push_subscriptions) ? [...profile.push_subscriptions] : [];

  if (profile.push_subscription?.endpoint && !existingList.some(s => s?.endpoint === profile.push_subscription.endpoint)) {
    existingList.push(profile.push_subscription);
  }

  const filtered = existingList.filter(s => s?.endpoint && s.endpoint !== subJson.endpoint);
  const updatedList = [...filtered, subJson].slice(-6);

  const { error: updateErr } = await supabase
    .from('profiles')
    .update({
      push_subscription: subJson,
      push_subscriptions: updatedList
    })
    .eq('id', profile.id);

  return { error: updateErr };
};

export const enableNativePush = async (userName: string) => {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    alert('Native Push notifications are not supported on this browser.');
    return;
  }

  try {
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      alert('Notification permission denied by browser.');
      return;
    }

    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }

    const { error } = await saveSubscriptionToProfile(userName, subscription);

    if (error) {
      console.error('Failed to save push subscription to Supabase:', error);
      alert('Failed to save push subscription to database.');
    } else {
      alert('📲 Native Push Notifications Enabled Successfully!');
    }
  } catch (err) {
    console.error('Error enabling native push:', err);
    alert('Error enabling push notifications: ' + err.message);
  }
};

export const syncPushSubscriptionSilently = async (userName: string) => {
  if (!userName) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;

    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }

    const subJson = typeof subscription?.toJSON === 'function' ? subscription.toJSON() : subscription;
    if (!subJson?.endpoint) return;

    const { data: profile } = await supabase
      .from('profiles')
      .select('push_subscriptions')
      .eq('name', userName)
      .single();

    const savedList = Array.isArray(profile?.push_subscriptions) ? profile.push_subscriptions : [];
    const alreadySynced = savedList.some(
      s => s?.endpoint === subJson.endpoint && s?.keys?.p256dh === subJson.keys?.p256dh
    );

    if (!alreadySynced) {
      await saveSubscriptionToProfile(userName, subJson);
    }
  } catch (err) {
    console.warn('Silent push auto-heal skipped:', err.message);
  }
};

export const sendNativePush = async ({ targetType, targetValue, title, message }) => {
  try {
    let query = supabase.from('profiles').select('id, push_subscription, push_subscriptions');
    if (targetType === 'role') {
      query = query.eq('role', targetValue);
    } else {
      query = query.eq('name', targetValue);
    }

    const { data, error } = await query;
    if (error || !data) return;

    for (const profile of data) {
      const subsMap = new Map();

      if (Array.isArray(profile.push_subscriptions)) {
        profile.push_subscriptions.forEach(s => {
          if (s?.endpoint) subsMap.set(s.endpoint, s);
        });
      }
      if (profile.push_subscription?.endpoint && !subsMap.has(profile.push_subscription.endpoint)) {
        subsMap.set(profile.push_subscription.endpoint, profile.push_subscription);
      }

      const subscriptions = Array.from(subsMap.values());
      await Promise.allSettled(
        subscriptions.map(subscription =>
          fetch('/api/notify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              subscription,
              profileId: profile.id,
              title,
              message
            })
          })
        )
      );
    }
  } catch (err) {
    console.error('Push Notification Error:', err);
  }
};

// --- DATABASE SERIALIZATION ---
export const mapToDb = (t) => {
  let dbPriority = t.priority || 'Routine';
  if (dbPriority === 'Standard') {
    dbPriority = 'Routine';
  }

  return {
    id: String(t.id),
    title: t.title || '',
    description: t.desc || '',
    company: t.company || '',
    template_name: t.templateName || '',
    assignees: t.assignees || [],
    date: t.date || null,
    date_scheduled: t.date || null,
    end_date: t.endDate || null,
    start_time: t.startTime || null,
    end_time: t.endTime || null,
    start_hour: t.startHour ?? null,
    duration: t.duration ?? null,
    time_label: t.timeLabel || 'All-Day',
    priority: dbPriority,
    type: t.type || 'flexible',
    status: t.status || 'pending',
    require_checklist: t.requireChecklist ?? false,
    checklist: t.checklist || [],
    requires_photo: t.requiresPhoto ?? false,
    requires_comment: t.requiresComment ?? false,
    allow_deadline_change: t.allowAssigneeDeadlineChange ?? false,
    recurrence_type: t.recurrenceType || 'once',
    active_days: t.activeDays || [],
    cadence_days: t.cadenceDays ?? 14,
    notify_on_complete: t.notifyOnComplete ?? true,
    notify_on_comment: t.notifyOnComment ?? true,
    notify_on_deadline_change: t.notifyOnDeadlineChange ?? true,
    notify_on_task_created: t.notifyOnTaskCreated ?? true,
    parent_task_id: t.parentTaskId ? String(t.parentTaskId) : null,
    parent_task_title: t.parentTaskTitle || null,
    parent_instance_date: t.parentInstanceDate || null,
    comments: t.comments || [],
    chained_steps: t.chainedSteps || [],
    completed_dates: t.completedDates || [],
    exception_dates: t.exceptionDates || [],
    rescheduled_dates: t.rescheduledDates || {},
    in_progress_dates: t.inProgressDates || [],
    paused_dates: t.pausedDates || [],
    created_by: t.createdBy || '',
    created_by_role: t.createdByRole || 'admin',
    seen_by: Array.isArray(t.seenBy) ? t.seenBy : [],
    is_overdue: t.isOverdue ?? false,
    overdue_notified: t.overdueNotified ?? false,
    is_long_term: t.isLongTerm ?? false,
    property_name: t.propertyName || '',
    unit_name: t.unitName || '',
    require_ai_qc: Boolean(t.requireAiQc),
    ai_qc_status: t.aiQcStatus || 'none',
    ai_qc_results: t.aiQcResults || {},
    task_type: t.taskType || 'general',
    deleted_at: t.deletedAt || null,
    deleted_by: t.deletedBy || null
  };
};

export const mapFromDb = (r) => {
  let mappedPriority = r.priority || 'Standard';
  if (mappedPriority === 'Medium' || mappedPriority === 'Low' || mappedPriority === 'Routine') {
    mappedPriority = 'Standard';
  }

  let parsedRescheduled = {};
  if (r.rescheduled_dates) {
    if (typeof r.rescheduled_dates === 'string') {
      try {
        parsedRescheduled = JSON.parse(r.rescheduled_dates);
      } catch {
        parsedRescheduled = {};
      }
    } else if (typeof r.rescheduled_dates === 'object') {
      parsedRescheduled = r.rescheduled_dates;
    }
  }

  return {
    id: String(r.id),
    title: r.title || '',
    desc: r.description || '',
    company: r.company || '',
    templateName: r.template_name || '',
    assignees: r.assignees || [],
    date: r.date || r.date_scheduled || '',
    endDate: r.end_date || null,
    startTime: r.start_time,
    endTime: r.end_time,
    startHour: r.start_hour ? Number(r.start_hour) : null,
    duration: r.duration ? Number(r.duration) : null,
    timeLabel: r.time_label || 'All-Day',
    priority: mappedPriority,
    type: r.type || 'flexible',
    status: r.status || 'pending',
    requireChecklist: r.require_checklist ?? false,
    checklist: typeof r.checklist === 'string' ? JSON.parse(r.checklist) : (r.checklist || []),
    requiresPhoto: r.requires_photo ?? false,
    requiresComment: r.requires_comment ?? false,
    allowAssigneeDeadlineChange: r.allow_deadline_change ?? false,
    recurrenceType: r.recurrence_type || 'once',
    activeDays: r.active_days || [],
    cadenceDays: r.cadence_days ?? 14,
    notifyOnComplete: r.notify_on_complete ?? true,
    notifyOnComment: r.notify_on_comment ?? true,
    notifyOnDeadlineChange: r.notify_on_deadline_change ?? true,
    notifyOnTaskCreated: r.notify_on_task_created ?? true,
    parentTaskId: r.parent_task_id,
    parentTaskTitle: r.parent_task_title,
    parentInstanceDate: r.parent_instance_date,
    comments: r.comments || [],
    chainedSteps: r.chained_steps || [],
    completedDates: r.completed_dates || [],
    exceptionDates: r.exception_dates || [],
    rescheduledDates: parsedRescheduled,
    inProgressDates: r.in_progress_dates || [],
    pausedDates: r.paused_dates || [],
    createdBy: r.created_by || '',
    createdByRole: r.created_by_role || '',
    seenBy: Array.isArray(r.seen_by) ? r.seen_by : [],
    createdAt: r.created_at || null,
    isOverdue: r.is_overdue ?? false,
    overdueNotified: r.overdue_notified ?? false,
    isLongTerm: r.is_long_term ?? false,
    propertyName: r.property_name || '',
    unitName: r.unit_name || '',
    requireAiQc: Boolean(r.require_ai_qc),
    aiQcStatus: r.ai_qc_status || 'none',
    taskType: r.task_type || 'general',
    deletedAt: r.deleted_at || null,
    deletedBy: r.deleted_by || null,
    aiQcResults: typeof r.ai_qc_results === 'string' ? JSON.parse(r.ai_qc_results) : (r.ai_qc_results || {})
  };
};

// --- TIME & STYLING HELPERS ---
export const timeToDecimal = (timeStr) => {
  if (!timeStr) return 9;
  const [h, m] = timeStr.split(':').map(Number);
  return h + m / 60;
};

export const decimalToTimeString = (dec) => {
  const hours = Math.floor(dec);
  const minutes = Math.round((dec - hours) * 60);
  const hStr = String(hours).padStart(2, '0');
  const mStr = String(minutes).padStart(2, '0');
  return `${hStr}:${mStr}`;
};

export const formatTimeLabel = (startStr, endStr) => {
  if (!startStr || !endStr) return 'All-Day';
  const formatSingle = (t) => {
    const [h, m] = t.split(':').map(Number);
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12 < 10 ? '0' + h12 : h12}:${m < 10 ? '0' + m : m} ${ampm}`;
  };
  return `${formatSingle(startStr)} - ${formatSingle(endStr)}`;
};

export const getCompanyBadgeStyle = (companyName: string) => {
  const palettes = [
    'bg-teal-100 text-teal-950 border-teal-300',
    'bg-indigo-100 text-indigo-950 border-indigo-300',
    'bg-amber-100 text-amber-950 border-amber-300',
    'bg-rose-100 text-rose-950 border-rose-300',
    'bg-sky-100 text-sky-950 border-sky-300',
    'bg-purple-100 text-purple-950 border-purple-300',
    'bg-lime-100 text-lime-950 border-lime-300'
  ];
  if (!companyName) return 'bg-gray-100 text-gray-800 border-gray-300';
  let hash = 0;
  for (let i = 0; i < companyName.length; i++) {
    hash = companyName.charCodeAt(i) + ((hash << 5) - hash);
  }
  return palettes[Math.abs(hash) % palettes.length];
};
