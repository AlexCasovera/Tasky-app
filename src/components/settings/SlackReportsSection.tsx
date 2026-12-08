// src/components/settings/SlackReportsSection.tsx
// @ts-nocheck
import { useState, useEffect } from 'react';
import { supabase } from '../../supabaseClient';
import { API_BASE_URL } from '../../utils';

export default function SlackReportsSection({
  userRole,
  loggedInUserObj,
  targetMemberObj,
  teamMembers,
  setTeamMembers,
  formatDateKey,
  currentDate
}) {
  const [dispatchEnabled, setDispatchEnabled] = useState(Boolean(loggedInUserObj?.dispatch_enabled));
  const [selectedDispatchMember, setSelectedDispatchMember] = useState(() => {
    return loggedInUserObj?.dispatch_target_name || loggedInUserObj?.name || (teamMembers[0]?.name || '');
  });
  const [onlyHighPriority, setOnlyHighPriority] = useState(Boolean(loggedInUserObj?.dispatch_priority_only));
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [dispatchStatusMessage, setDispatchStatusMessage] = useState('');
  const [isSavingSlackId, setIsSavingSlackId] = useState(false);

  // Admin EOD Group Report State
  const [eodEnabled, setEodEnabled] = useState(false);
  const [eodChannelId, setEodChannelId] = useState('');
  const [eodIncludedMembers, setEodIncludedMembers] = useState([]);
  const [isSavingEod, setIsSavingEod] = useState(false);
  const [isSendingEodTest, setIsSendingEodTest] = useState(false);
  const [eodStatusMessage, setEodStatusMessage] = useState('');

  const activeTargetObj = teamMembers.find(m => m.name === selectedDispatchMember) || targetMemberObj || teamMembers[0];

  // Hydrate saved Slack Morning Dispatch preferences from Supabase when Settings opens
  useEffect(() => {
    if (!loggedInUserObj?.id) return;

    let isMounted = true;
    const loadDispatchPreferences = async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('dispatch_enabled, dispatch_target_name, dispatch_priority_only, slack_user_id')
        .eq('id', loggedInUserObj.id)
        .single();

      if (!isMounted || error || !data) return;

      setDispatchEnabled(Boolean(data.dispatch_enabled));
      if (data.dispatch_target_name) {
        setSelectedDispatchMember(data.dispatch_target_name);
      } else if (loggedInUserObj.name) {
        setSelectedDispatchMember(loggedInUserObj.name);
      }
      setOnlyHighPriority(Boolean(data.dispatch_priority_only));

      setTeamMembers(prev =>
        prev.map(m =>
          m.id === loggedInUserObj.id
            ? {
                ...m,
                dispatch_enabled: Boolean(data.dispatch_enabled),
                dispatch_target_name: data.dispatch_target_name || m.name,
                dispatch_priority_only: Boolean(data.dispatch_priority_only),
                slackUserId: data.slack_user_id || m.slackUserId || ''
              }
            : m
        )
      );
    };

    loadDispatchPreferences();
    return () => {
      isMounted = false;
    };
  }, [loggedInUserObj?.id]);

  useEffect(() => {
    if (userRole !== 'admin') return;
    const loadEodSettings = async () => {
      const { data, error } = await supabase
        .from('eod_report_settings')
        .select('*')
        .eq('id', 'default')
        .single();
      if (!error && data) {
        setEodEnabled(Boolean(data.enabled));
        setEodChannelId(data.slack_channel_id || '');
        const savedList = Array.isArray(data.included_members) ? data.included_members : [];
        setEodIncludedMembers(savedList.length > 0 ? savedList : teamMembers.map(m => m.name));
      } else {
        setEodIncludedMembers(teamMembers.map(m => m.name));
      }
    };
    loadEodSettings();
  }, [userRole, teamMembers.length]);

  const handleDispatchPreferenceChange = async (field, value) => {
    if (!loggedInUserObj) return;

    if (field === 'dispatch_enabled') setDispatchEnabled(value);
    if (field === 'dispatch_target_name') setSelectedDispatchMember(value);
    if (field === 'dispatch_priority_only') setOnlyHighPriority(value);

    const { error } = await supabase
      .from('profiles')
      .update({ [field]: value })
      .eq('id', loggedInUserObj.id);

    if (error) {
      alert(`Error saving ${field}: ${error.message}`);
    } else {
      setTeamMembers(prev =>
        prev.map(m => (m.id === loggedInUserObj.id ? { ...m, [field]: value } : m))
      );
    }
  };

  const handleQuickSaveSlackId = async (newSlackId) => {
    if (!loggedInUserObj) return;
    setIsSavingSlackId(true);
    setDispatchStatusMessage('');

    const cleanId = newSlackId.trim();
    const { error } = await supabase
      .from('profiles')
      .update({ slack_user_id: cleanId || null })
      .eq('id', loggedInUserObj.id);

    if (error) {
      alert(`Error saving Slack ID: ${error.message}`);
    } else {
      setTeamMembers(prev =>
        prev.map(m => (m.id === loggedInUserObj?.id ? { ...m, slackUserId: cleanId } : m))
      );
      setDispatchStatusMessage('✓ Slack ID saved successfully');
    }
    setIsSavingSlackId(false);
  };

  const handleSendTestDispatch = async () => {
    if (!loggedInUserObj?.slackUserId) {
      alert(`Please save a Slack Member ID for your account (${loggedInUserObj?.name || 'this user'}) first.`);
      return;
    }

    setIsSendingTest(true);
    setDispatchStatusMessage('');

    const payload = {
      targetMemberName: activeTargetObj.name,
      slackUserId: loggedInUserObj.slackUserId,
      onlyHighPriority,
      date: formatDateKey ? formatDateKey(currentDate || new Date()) : new Date().toISOString().split('T')[0]
    };

    try {
      let response;
      try {
        response = await fetch(`${API_BASE_URL}/api/dispatch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      } catch {
        response = await fetch('/api/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }

      if (!response.ok && response.status === 404) {
        response = await fetch('/api/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }

      const data = await response.json();
      if (!response.ok) {
        alert(`Error sending test: ${data.error || 'Unknown error'}`);
      } else {
        alert(`✓ Dispatch sent to Slack! Delivered agenda with ${data.count} task${data.count === 1 ? '' : 's'}.`);
      }
    } catch (err) {
      alert(`Error sending test: ${err.message}`);
    } finally {
      setIsSendingTest(false);
    }
  };

  const handleSaveEodSettings = async (overrideUpdates = {}) => {
    setIsSavingEod(true);
    setEodStatusMessage('');

    const nextEnabled = overrideUpdates.enabled !== undefined ? overrideUpdates.enabled : eodEnabled;
    const nextChannel = (overrideUpdates.slack_channel_id !== undefined ? overrideUpdates.slack_channel_id : eodChannelId).trim();
    const nextMembers = overrideUpdates.included_members !== undefined ? overrideUpdates.included_members : eodIncludedMembers;

    const { error } = await supabase
      .from('eod_report_settings')
      .upsert({
        id: 'default',
        enabled: nextEnabled,
        slack_channel_id: nextChannel,
        included_members: nextMembers,
        updated_at: new Date().toISOString()
      });

    if (error) {
      alert(`Error saving EOD settings: ${error.message}`);
    } else {
      setEodStatusMessage('✓ EOD Report settings saved');
    }
    setIsSavingEod(false);
  };

  const handleToggleEodMember = async (name) => {
    const updated = eodIncludedMembers.includes(name)
      ? eodIncludedMembers.filter(m => m !== name)
      : [...eodIncludedMembers, name];
    setEodIncludedMembers(updated);
    await handleSaveEodSettings({ included_members: updated });
  };

  const handleSendTestEodReport = async () => {
    if (!eodChannelId.trim()) {
      return alert('Please enter and save a Slack Channel / Group Chat ID first.');
    }
    if (eodIncludedMembers.length === 0) {
      return alert('Please select at least one employee to include in the EOD report.');
    }

    setIsSendingEodTest(true);
    setEodStatusMessage('');

    const payload = {
      isTest: true,
      channelId: eodChannelId.trim(),
      includedMembers: eodIncludedMembers,
      date: formatDateKey ? formatDateKey(currentDate || new Date()) : new Date().toISOString().split('T')[0]
    };

    try {
      let response;
      try {
        response = await fetch(`${API_BASE_URL}/api/eod-report`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      } catch {
        response = await fetch('/api/eod-report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }

      if (!response.ok && response.status === 404) {
        response = await fetch('/api/eod-report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }

      const data = await response.json();
      if (!response.ok) {
        alert(`Error sending EOD report: ${data.error || 'Unknown error'}`);
      } else {
        alert(
          `✓ EOD Report sent to Slack group chat!\n\n` +
          `• Date: ${data.date}\n` +
          `• Employees Included: ${data.employeesIncluded}\n` +
          `• Completed Tasks Listed: ${data.totalCompletedEntries}`
        );
      }
    } catch (err) {
      alert(`Error sending EOD report: ${err.message}`);
    } finally {
      setIsSendingEodTest(false);
    }
  };

  return (
    <>
      {/* SLACK MORNING DISPATCH */}
      <div className="bg-white p-4 rounded-lg border border-emerald-300 flex flex-col gap-3 shadow-2xs">
        <div className="flex justify-between items-center">
          <div className="flex items-center gap-1.5">
            <span className="text-base">☀️</span>
            <h4 className="font-bold text-xs uppercase tracking-wider text-emerald-950">Slack Morning Dispatch</h4>
          </div>
          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              checked={dispatchEnabled}
              onChange={(e) => handleDispatchPreferenceChange('dispatch_enabled', e.target.checked)}
              className="sr-only peer"
            />
            <div className="w-9 h-5 bg-gray-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
          </label>
        </div>

        <p className="text-[10px] text-gray-500">
          Receive an automated morning breakdown of your tasks directly in Slack every weekday at 8:00 AM (AZ Time).
        </p>

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-gray-100">
          <span className="text-xs font-bold text-gray-700">Include tasks for:</span>
          <select
            value={selectedDispatchMember}
            onChange={(e) => handleDispatchPreferenceChange('dispatch_target_name', e.target.value)}
            className="text-xs font-bold p-1.5 border border-gray-300 rounded bg-white"
          >
            {teamMembers.map(m => (
              <option key={m.id} value={m.name}>{m.name} ({m.role})</option>
            ))}
          </select>
        </div>

        <div className="bg-gray-50 p-2.5 rounded border border-gray-200 flex flex-col gap-1.5 text-xs">
          <div className="flex justify-between items-center">
            <span className="font-bold text-[11px] text-gray-700">
              Slack Destination ID ({loggedInUserObj?.name}):
            </span>
            {loggedInUserObj?.slackUserId ? (
              <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                ✓ Connected
              </span>
            ) : (
              <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">
                Missing ID
              </span>
            )}
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={loggedInUserObj?.slackUserId || ''}
              onChange={(e) => {
                const val = e.target.value;
                setTeamMembers(prev =>
                  prev.map(m => (m.id === loggedInUserObj?.id ? { ...m, slackUserId: val } : m))
                );
              }}
              placeholder="e.g. U08S5KMHT08"
              className="flex-1 p-1.5 text-xs font-mono border rounded bg-white"
            />
            <button
              type="button"
              disabled={isSavingSlackId}
              onClick={() => handleQuickSaveSlackId(loggedInUserObj?.slackUserId || '')}
              className="bg-gray-800 text-white px-2.5 py-1 text-xs font-bold rounded hover:bg-black transition"
            >
              {isSavingSlackId ? 'Saving...' : 'Save'}
            </button>
          </div>
          {dispatchStatusMessage && (
            <span className="text-[10px] text-emerald-700 font-semibold">{dispatchStatusMessage}</span>
          )}
        </div>

        <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={onlyHighPriority}
            onChange={(e) => handleDispatchPreferenceChange('dispatch_priority_only', e.target.checked)}
            className="accent-emerald-600 w-3.5 h-3.5"
          />
          <span>Only include High Priority tasks</span>
        </label>

        <button
          type="button"
          disabled={isSendingTest}
          onClick={handleSendTestDispatch}
          className="w-full bg-emerald-50 text-emerald-900 border border-emerald-300 py-2 rounded text-xs font-bold hover:bg-emerald-100 transition shadow-2xs flex items-center justify-center gap-1.5"
        >
          <span>⚡</span> {isSendingTest ? 'Sending Dispatch...' : 'Send Test to My Slack'}
        </button>
      </div>

      {/* ADMIN ONLY: SLACK END OF DAY (EOD) GROUP REPORT */}
      {userRole === 'admin' && (
        <div className="bg-white p-4 rounded-lg border border-indigo-300 flex flex-col gap-3 shadow-2xs">
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-1.5">
              <span className="text-base">📊</span>
              <h4 className="font-bold text-xs uppercase tracking-wider text-indigo-950">Slack End-of-Day Report</h4>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={eodEnabled}
                onChange={async (e) => {
                  const val = e.target.checked;
                  setEodEnabled(val);
                  await handleSaveEodSettings({ enabled: val });
                }}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-gray-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-600"></div>
            </label>
          </div>

          <p className="text-[10px] text-gray-500">
            Posts one consolidated summary of each selected employee's completed tasks into your dedicated Slack group chat every weekday at 6:00 PM (AZ Time).
          </p>

          <div className="bg-gray-50 p-2.5 rounded border border-gray-200 flex flex-col gap-1.5 text-xs">
            <div className="flex justify-between items-center">
              <span className="font-bold text-[11px] text-gray-700">
                Slack Group Chat / Channel ID:
              </span>
              {eodChannelId.trim() ? (
                <span className="text-[10px] font-bold text-indigo-700 bg-indigo-100 px-1.5 py-0.5 rounded">
                  ✓ Set
                </span>
              ) : (
                <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">
                  Missing ID
                </span>
              )}
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={eodChannelId}
                onChange={(e) => setEodChannelId(e.target.value)}
                placeholder="e.g. C08XXXXXXXX"
                className="flex-1 p-1.5 text-xs font-mono border rounded bg-white"
              />
              <button
                type="button"
                disabled={isSavingEod}
                onClick={() => handleSaveEodSettings()}
                className="bg-gray-800 text-white px-2.5 py-1 text-xs font-bold rounded hover:bg-black transition"
              >
                {isSavingEod ? 'Saving...' : 'Save'}
              </button>
            </div>
            <span className="text-[9px] text-gray-400">
              In Slack: Open the group chat → Click channel name at top → Copy Channel ID at the bottom (and invite your Tasky bot).
            </span>
            {eodStatusMessage && (
              <span className="text-[10px] text-indigo-700 font-semibold">{eodStatusMessage}</span>
            )}
          </div>

          <div className="bg-indigo-50/50 p-2.5 rounded border border-indigo-200 flex flex-col gap-1.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-950">
              Employees Included in EOD Report ({eodIncludedMembers.length}/{teamMembers.length}):
            </span>
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              {teamMembers.map(m => (
                <label key={m.id} className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={eodIncludedMembers.includes(m.name)}
                    onChange={() => handleToggleEodMember(m.name)}
                    className="accent-indigo-600 w-3.5 h-3.5"
                  />
                  <span className="truncate font-semibold">{m.name}</span>
                </label>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={isSendingEodTest}
            onClick={handleSendTestEodReport}
            className="w-full bg-indigo-50 text-indigo-950 border border-indigo-300 py-2 rounded text-xs font-bold hover:bg-indigo-100 transition shadow-2xs flex items-center justify-center gap-1.5"
          >
            <span>⚡</span> {isSendingEodTest ? 'Sending EOD Report...' : 'Send Test EOD Report Now'}
          </button>
        </div>
      )}
    </>
  );
}