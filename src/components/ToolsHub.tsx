// src/components/ToolsHub.tsx
// @ts-nocheck
import React, { useState, useEffect, useRef } from 'react';
import { supabase } from '../supabaseClient';
import { API_BASE_URL, mapToDb } from '../utils';
import ReceiptScannerTool from './ReceiptScannerTool';

const formatSeconds = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
};

// Splits single-blob transcripts into clean speaker turns
function parseTranscriptTurns(rawText) {
  if (!rawText || !rawText.trim()) return [];
  // Normalize inline "Speaker 1:" or "Name:" patterns onto new lines
  const normalized = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\s+(?=(?:Speaker\s+\d+|[A-Z][a-zA-Z0-9 .'-]{1,24}):\s)/g, '\n\n');

  return normalized
    .split(/\n+/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const match = line.match(/^((?:Speaker\s+\d+|[A-Z][a-zA-Z0-9 .'-]{1,24})):\s*(.*)$/s);
      if (match) {
        return { speaker: match[1].trim(), text: match[2].trim() };
      }
      return { speaker: '', text: line };
    });
}

export default function ToolsHub({
  userRole,
  currentProfile,
  currentUserName,
  teamMembers,
  masterCompanyList,
  companiesData,
  setTasks,
  dispatchNotification,
  formatDateKey
}) {
  const isAdmin = String(userRole || '').toLowerCase() === 'admin';
  const canUseMeetingNotes = isAdmin || Boolean(currentProfile?.meetingNotesAccess);
  const canUseReceiptScanner = isAdmin || Boolean(currentProfile?.receiptScannerAccess);

  const [activeTool, setActiveTool] = useState(() =>
    canUseMeetingNotes ? 'meeting-notes' : 'receipt-scanner'
  );

  // Saved Meetings State
  const [meetings, setMeetings] = useState([]);
  const [selectedMeetingId, setSelectedMeetingId] = useState(null);
  const [detailTab, setDetailTab] = useState('summary');
  const [transcriptSearch, setTranscriptSearch] = useState('');
  const [isLoadingMeetings, setIsLoadingMeetings] = useState(true);

  // Recorder & Upload State
  const [captureMode, setCaptureMode] = useState('mic'); // 'mic' | 'meet'
  const [meetingTitleInput, setMeetingTitleInput] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStage, setProcessingStage] = useState('');
  const [isDraggingAudio, setIsDraggingAudio] = useState(false);

  // Editable Action Items State for Selected Meeting
  const [editableItems, setEditableItems] = useState([]);
  const [isDeployingTasks, setIsDeployingTasks] = useState(false);

  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const streamsRef = useRef([]);
  const audioCtxRef = useRef(null);
  const wakeLockRef = useRef(null);
  const timerRef = useRef(null);
  const audioInputRef = useRef(null);
  const durationSnapshotRef = useRef(0);

  const fetchMeetings = async () => {
    setIsLoadingMeetings(true);
    try {
      let query = supabase
        .from('meeting_notes')
        .select('*')
        .order('created_at', { ascending: false });

      if (!isAdmin && currentUserName) {
        query = query.eq('created_by', currentUserName);
      }

      const { data, error } = await query;
      if (!error && data) {
        setMeetings(data);
        if (!selectedMeetingId && data.length > 0) {
          setSelectedMeetingId(data[0].id);
        }
      }
    } finally {
      setIsLoadingMeetings(false);
    }
  };

  useEffect(() => {
    fetchMeetings();
  }, [userRole, currentUserName]);

  const selectedMeeting = meetings.find(m => m.id === selectedMeetingId) || null;

  useEffect(() => {
    if (!selectedMeeting) {
      setEditableItems([]);
      return;
    }
    const rawItems = Array.isArray(selectedMeeting.action_items) ? selectedMeeting.action_items : [];
    const defaultComp = masterCompanyList[0] || '';
    const todayStr = formatDateKey(new Date());

    setEditableItems(
      rawItems.map((item, idx) => ({
        id: item.id || `act-${idx}`,
        selected: !item.created,
        created: Boolean(item.created),
        title: item.title || '',
        description: item.description || '',
        assignee: item.assignee || item.suggested_assignee || '',
        company: item.company || item.suggested_company || defaultComp,
        priority: item.priority === 'High' ? 'High' : 'Standard',
        date: item.date || item.suggested_date || todayStr
      }))
    );
    setDetailTab('summary');
    setTranscriptSearch('');
  }, [selectedMeeting?.id]);

  const cleanupMediaResources = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    streamsRef.current.forEach(s => {
      try {
        s.getTracks().forEach(t => t.stop());
      } catch {
        // ignore
      }
    });
    streamsRef.current = [];
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (wakeLockRef.current) {
      wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
  };

  useEffect(() => {
    return () => cleanupMediaResources();
  }, []);

  const handleStartRecording = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return alert('Microphone recording is not supported in this browser. You can still upload an audio file below.');
    }

    try {
      let recordStream;
      const activeStreams = [];

      if (captureMode === 'meet') {
        if (!navigator.mediaDevices.getDisplayMedia) {
          return alert('Tab/system audio capture is only supported on desktop Chrome/Edge. Switch to "In-Person Mic" on mobile.');
        }

        // Capture Google Meet tab audio + user's microphone and mix them together
        const displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true
        });
        activeStreams.push(displayStream);

        const systemAudioTracks = displayStream.getAudioTracks();
        if (systemAudioTracks.length === 0) {
          displayStream.getTracks().forEach(t => t.stop());
          return alert(
            'No call audio was shared.\n\nPlease click Start again, select your Google Meet tab, and make sure the "Also share tab audio" toggle is turned ON.'
          );
        }

        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        activeStreams.push(micStream);

        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        const audioCtx = new AudioContextClass();
        audioCtxRef.current = audioCtx;
        const dest = audioCtx.createMediaStreamDestination();

        const sysSource = audioCtx.createMediaStreamSource(new MediaStream(systemAudioTracks));
        const micSource = audioCtx.createMediaStreamSource(micStream);
        sysSource.connect(dest);
        micSource.connect(dest);

        // Stop recording automatically if user clicks "Stop sharing" in Chrome's top bar
        systemAudioTracks[0].onended = () => {
          if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            handleStopRecording();
          }
        };

        recordStream = dest.stream;
      } else {
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        activeStreams.push(micStream);
        recordStream = micStream;
      }

      streamsRef.current = activeStreams;

      if ('wakeLock' in navigator) {
        try {
          wakeLockRef.current = await navigator.wakeLock.request('screen');
        } catch {
          // Optional
        }
      }

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus'
      ];
      const chosenType = preferredTypes.find(t => window.MediaRecorder?.isTypeSupported(t)) || '';

      const recorder = new MediaRecorder(
        recordStream,
        chosenType ? { mimeType: chosenType, audioBitsPerSecond: 32000 } : undefined
      );

      audioChunksRef.current = [];
      durationSnapshotRef.current = 0;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        cleanupMediaResources();

        const blobType = recorder.mimeType || chosenType || 'audio/webm';
        const audioBlob = new Blob(audioChunksRef.current, { type: blobType });
        const ext = blobType.includes('mp4') ? 'm4a' : blobType.includes('ogg') ? 'ogg' : 'webm';
        const recordedFile = new File([audioBlob], `meeting-${Date.now()}.${ext}`, { type: blobType });

        await processAudioFile(recordedFile, durationSnapshotRef.current);
      };

      mediaRecorderRef.current = recorder;
      recorder.start(1000);

      setIsRecording(true);
      setIsPaused(false);
      setElapsedSeconds(0);

      timerRef.current = setInterval(() => {
        setElapsedSeconds(prev => {
          const next = prev + 1;
          durationSnapshotRef.current = next;
          return next;
        });
      }, 1000);
    } catch (err) {
      cleanupMediaResources();
      if (err.name !== 'NotAllowedError') {
        alert(`Could not start recording: ${err.message}`);
      }
    }
  };

  const handleTogglePause = () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording') {
      rec.pause();
      setIsPaused(true);
      if (timerRef.current) clearInterval(timerRef.current);
    } else if (rec.state === 'paused') {
      rec.resume();
      setIsPaused(false);
      timerRef.current = setInterval(() => {
        setElapsedSeconds(prev => {
          const next = prev + 1;
          durationSnapshotRef.current = next;
          return next;
        });
      }, 1000);
    }
  };

  const handleStopRecording = () => {
    const rec = mediaRecorderRef.current;
    if (!rec || rec.state === 'inactive') return;
    setIsRecording(false);
    setIsPaused(false);
    rec.stop();
  };

  const handleCancelRecording = () => {
    const rec = mediaRecorderRef.current;
    if (rec) {
      rec.onstop = null;
      if (rec.state !== 'inactive') rec.stop();
    }
    cleanupMediaResources();
    audioChunksRef.current = [];
    setIsRecording(false);
    setIsPaused(false);
    setElapsedSeconds(0);
  };

  const processAudioFile = async (file, durationSec = 0) => {
    if (!file) return;
    setIsProcessing(true);
    setProcessingStage('Uploading compressed audio...');

    const ext = (file.name?.split('.').pop() || 'webm').toLowerCase();
    const storagePath = `meeting-audio/mtg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}.${ext}`;

    try {
      const { error: upErr } = await supabase.storage
        .from('task-proofs')
        .upload(storagePath, file, { contentType: file.type || 'audio/webm' });

      if (upErr) throw new Error(`Audio upload failed: ${upErr.message}`);

      const { data: pubData } = supabase.storage.from('task-proofs').getPublicUrl(storagePath);
      const audioUrl = pubData?.publicUrl;

      setProcessingStage('Gemini is listening, summarizing & extracting action items...');

      const payload = {
        audioUrl,
        mimeType: file.type || 'audio/webm',
        storagePath,
        meetingTitle: meetingTitleInput.trim(),
        teamMembers: teamMembers.map(m => m.name),
        companies: masterCompanyList,
        todayDate: formatDateKey(new Date())
      };

      let res;
      try {
        res = await fetch(`${API_BASE_URL}/api/meeting-notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.status === 404) throw new Error('Primary endpoint 404');
      } catch {
        res = await fetch('/api/meeting-notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }

      const rawText = await res.text();
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`Server returned HTTP ${res.status}: ${rawText.slice(0, 140)}`);
      }

      if (!res.ok) throw new Error(data.error || 'Meeting analysis failed.');

      const formattedActions = (data.actionItems || []).map((a, idx) => ({
        id: `act-${Date.now()}-${idx}`,
        title: a.title || '',
        description: a.description || '',
        suggested_assignee: a.suggested_assignee || '',
        suggested_company: a.suggested_company || '',
        priority: a.priority === 'High' ? 'High' : 'Standard',
        suggested_date: a.suggested_date || formatDateKey(new Date()),
        created: false
      }));

      // Normalize speaker turns with blank lines before saving
      const cleanTranscript = parseTranscriptTurns(data.transcript || '')
        .map(t => (t.speaker ? `${t.speaker}: ${t.text}` : t.text))
        .join('\n\n');

      const newMeetingRecord = {
        id: `mtg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        title: meetingTitleInput.trim() || data.suggestedTitle || 'Meeting Notes',
        created_by: currentUserName || 'Team Member',
        duration_seconds: durationSec,
        summary: data.summary || '',
        action_items: formattedActions,
        transcript: cleanTranscript
      };

      const { error: dbErr } = await supabase.from('meeting_notes').insert(newMeetingRecord);
      if (dbErr) throw new Error(`Database save failed: ${dbErr.message}`);

      setMeetingTitleInput('');
      setElapsedSeconds(0);
      setMeetings(prev => [newMeetingRecord, ...prev]);
      setSelectedMeetingId(newMeetingRecord.id);
    } catch (err) {
      alert(`Meeting Note Taker Error: ${err.message}`);
    } finally {
      setIsProcessing(false);
      setProcessingStage('');
      if (audioInputRef.current) audioInputRef.current.value = '';
    }
  };

  const handleUpdateEditableItem = (id, field, value) => {
    setEditableItems(prev => prev.map(item => (item.id === id ? { ...item, [field]: value } : item)));
  };

  const handleAddManualActionItem = () => {
    setEditableItems(prev => [
      ...prev,
      {
        id: `act-${Date.now()}`,
        selected: true,
        created: false,
        title: '',
        description: '',
        assignee: '',
        company: masterCompanyList[0] || '',
        priority: 'Standard',
        date: formatDateKey(new Date())
      }
    ]);
  };

  const handleCreateSelectedTasks = async () => {
    const toCreate = editableItems.filter(i => i.selected && !i.created && i.title.trim());
    if (toCreate.length === 0) {
      return alert('Select at least one action item with a title to create tasks.');
    }

    setIsDeployingTasks(true);
    try {
      const nowStamp =
        new Date().toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) +
        ' @ ' +
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      const newTaskObjects = [];

      for (const item of toCreate) {
        const assigneesArr = item.assignee ? [item.assignee] : [];
        const comp = item.company || masterCompanyList[0] || '';
        const newTask = {
          id: `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          title: item.title.trim(),
          desc: item.description.trim() || `Action item from meeting: "${selectedMeeting.title}"`,
          company: comp,
          assignees: assigneesArr,
          date: item.date || formatDateKey(new Date()),
          endDate: null,
          startTime: null,
          endTime: null,
          startHour: null,
          duration: null,
          timeLabel: 'All-Day',
          priority: item.priority || 'Standard',
          requireChecklist: false,
          checklist: [],
          requiresPhoto: false,
          requiresComment: false,
          allowAssigneeDeadlineChange: true,
          recurrenceType: 'once',
          activeDays: [],
          cadenceDays: 14,
          completedDates: [],
          exceptionDates: [],
          rescheduledDates: {},
          inProgressDates: [],
          pausedDates: [],
          createdBy: currentUserName,
          chainedSteps: [],
          type: 'flexible',
          status: 'pending',
          notifyOnComplete: true,
          notifyOnComment: true,
          notifyOnDeadlineChange: true,
          notifyOnTaskCreated: true,
          isLongTerm: false,
          propertyName: '',
          unitName: '',
          requireAiQc: false,
          aiQcStatus: 'none',
          aiQcResults: {},
          comments: [`🎙️ Created from Meeting Notes ("${selectedMeeting.title}") by ${currentUserName} [${nowStamp}]`]
        };

        const { error: insErr } = await supabase.from('tasks').insert(mapToDb(newTask));
        if (insErr) throw new Error(`Error creating "${newTask.title}": ${insErr.message}`);

        newTaskObjects.push(newTask);

        assigneesArr.forEach(assigneeName => {
          dispatchNotification(
            'userName',
            assigneeName,
            'new_task',
            `🎙️ New Task from Meeting "${selectedMeeting.title}": "${newTask.title}" (${comp})`,
            '🎙️ New Meeting Action Item',
            `You were assigned "${newTask.title}" from "${selectedMeeting.title}".`,
            newTask.id,
            newTask.date
          );
        });
      }

      setTasks(prev => [...newTaskObjects, ...prev]);

      const createdIds = new Set(toCreate.map(i => i.id));
      const updatedEditable = editableItems.map(item =>
        createdIds.has(item.id) ? { ...item, created: true, selected: false } : item
      );
      setEditableItems(updatedEditable);

      const persistedActions = updatedEditable.map(item => ({
        id: item.id,
        title: item.title,
        description: item.description,
        suggested_assignee: item.assignee,
        suggested_company: item.company,
        priority: item.priority,
        suggested_date: item.date,
        created: item.created
      }));

      await supabase
        .from('meeting_notes')
        .update({ action_items: persistedActions })
        .eq('id', selectedMeeting.id);

      setMeetings(prev =>
        prev.map(m => (m.id === selectedMeeting.id ? { ...m, action_items: persistedActions } : m))
      );

      alert(`✓ Created ${newTaskObjects.length} task${newTaskObjects.length === 1 ? '' : 's'} on your Tasky board!`);
    } catch (err) {
      alert(err.message);
    } finally {
      setIsDeployingTasks(false);
    }
  };

  const handleDeleteMeeting = async (meeting) => {
    if (!window.confirm(`Delete meeting notes "${meeting.title}"?`)) return;
    await supabase.from('meeting_notes').delete().eq('id', meeting.id);
    const remaining = meetings.filter(m => m.id !== meeting.id);
    setMeetings(remaining);
    if (selectedMeetingId === meeting.id) {
      setSelectedMeetingId(remaining[0]?.id || null);
    }
  };

  const selectedCount = editableItems.filter(i => i.selected && !i.created && i.title.trim()).length;

  const parsedTranscriptTurns = selectedMeeting
    ? parseTranscriptTurns(selectedMeeting.transcript || '')
    : [];

  const filteredTranscriptTurns = transcriptSearch.trim()
    ? parsedTranscriptTurns.filter(t =>
        `${t.speaker} ${t.text}`.toLowerCase().includes(transcriptSearch.toLowerCase())
      )
    : parsedTranscriptTurns;

  return (
    <div className="flex flex-col gap-5 animate-fade-in">
      {/* TOOLS HUB HEADER */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-gray-300 pb-4">
        <div>
          <span className="text-[11px] font-bold text-[#A9B1A6] uppercase tracking-wider">Operations Utility Suite</span>
          <h1 className="text-2xl font-serif font-bold text-gray-900">🧰 Tasky Tools</h1>
        </div>

        <div className="flex items-center gap-2 bg-gray-200 p-1 rounded-lg border border-gray-300 flex-wrap">
          {canUseMeetingNotes && (
            <button
              type="button"
              onClick={() => setActiveTool('meeting-notes')}
              className={`px-3.5 py-1.5 text-xs font-bold rounded transition flex items-center gap-1.5 ${
                activeTool === 'meeting-notes'
                  ? 'bg-white text-gray-900 shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <span>🎙️</span>
              <span>AI Meeting Note Taker</span>
            </button>
          )}
          {canUseReceiptScanner && (
            <button
              type="button"
              onClick={() => setActiveTool('receipt-scanner')}
              className={`px-3.5 py-1.5 text-xs font-bold rounded transition flex items-center gap-1.5 ${
                activeTool === 'receipt-scanner'
                  ? 'bg-white text-gray-900 shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <span>🧾</span>
              <span>Receipt Scanner</span>
            </button>
          )}
        </div>
      </div>

      {/* TOOL 1: AI MEETING NOTE TAKER */}
      {activeTool === 'meeting-notes' && canUseMeetingNotes && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* LEFT COLUMN: RECORDER + SAVED MEETINGS LIST */}
          <div className="lg:col-span-4 flex flex-col gap-4">
            <div className="bg-white p-4 rounded-lg border border-gray-200 shadow-xs flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-xs uppercase tracking-wider text-gray-700 flex items-center gap-1.5">
                  <span>🎙️</span> New Meeting Capture
                </h3>
                {isRecording && (
                  <span className="flex items-center gap-1.5 text-xs font-mono font-bold text-red-600 bg-red-50 border border-red-200 px-2 py-0.5 rounded-full">
                    <span className={`w-2 h-2 rounded-full bg-red-600 ${isPaused ? '' : 'animate-pulse'}`}></span>
                    {formatSeconds(elapsedSeconds)}
                  </span>
                )}
              </div>

              <input
                type="text"
                value={meetingTitleInput}
                onChange={(e) => setMeetingTitleInput(e.target.value)}
                disabled={isProcessing}
                placeholder="Meeting Title (optional — AI can name it)"
                className="w-full p-2 text-xs border border-gray-300 rounded bg-gray-50 focus:bg-white focus:outline-none"
              />

              {/* CAPTURE SOURCE SELECTOR (IN-PERSON MIC VS GOOGLE MEET TAB AUDIO) */}
              {!isRecording && !isProcessing && (
                <div className="grid grid-cols-2 gap-1.5 bg-gray-100 p-1 rounded-lg border border-gray-200 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setCaptureMode('mic')}
                    className={`py-1.5 px-2 rounded transition ${
                      captureMode === 'mic'
                        ? 'bg-white text-gray-900 shadow-2xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    🎙️ In-Person Mic
                  </button>
                  <button
                    type="button"
                    onClick={() => setCaptureMode('meet')}
                    className={`py-1.5 px-2 rounded transition ${
                      captureMode === 'meet'
                        ? 'bg-white text-blue-900 shadow-2xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    💻 Google Meet / Call
                  </button>
                </div>
              )}

              {!isRecording && !isProcessing && captureMode === 'meet' && (
                <p className="text-[11px] text-blue-900 bg-blue-50 border border-blue-200 rounded p-2 leading-snug">
                  Select your <strong>Google Meet browser tab</strong> when prompted and turn ON <strong>"Also share tab audio"</strong> so Tasky captures both your mic and everyone on the call.
                </p>
              )}

              {isProcessing ? (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-center flex flex-col items-center gap-2">
                  <span className="text-2xl animate-pulse">✨</span>
                  <span className="text-xs font-bold text-blue-950">{processingStage}</span>
                  <span className="text-[10px] text-blue-700">
                    Audio is automatically deleted from storage once analysis finishes.
                  </span>
                </div>
              ) : !isRecording ? (
                <div className="flex flex-col gap-2.5">
                  <button
                    type="button"
                    onClick={handleStartRecording}
                    className="w-full bg-[#333333] hover:bg-black text-white py-2.5 px-4 rounded-lg text-xs font-bold shadow-sm transition flex items-center justify-center gap-2"
                  >
                    <span className="w-2.5 h-2.5 rounded-full bg-red-500"></span>
                    <span>
                      {captureMode === 'meet' ? 'Start Google Meet Capture' : 'Start In-Person Recording'}
                    </span>
                  </button>

                  <div
                    onDragOver={(e) => { e.preventDefault(); setIsDraggingAudio(true); }}
                    onDragLeave={() => setIsDraggingAudio(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDraggingAudio(false);
                      if (e.dataTransfer.files?.[0]) processAudioFile(e.dataTransfer.files[0], 0);
                    }}
                    onClick={() => audioInputRef.current?.click()}
                    className={`p-3 rounded-lg border-2 border-dashed cursor-pointer text-center transition ${
                      isDraggingAudio
                        ? 'border-blue-500 bg-blue-50'
                        : 'border-gray-300 bg-gray-50 hover:border-gray-400'
                    }`}
                  >
                    <input
                      ref={audioInputRef}
                      type="file"
                      accept="audio/*,.m4a,.mp3,.wav,.webm,.ogg"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.[0]) processAudioFile(e.target.files[0], 0);
                      }}
                    />
                    <span className="text-xs font-bold text-gray-700 block">
                      📁 Or drop / upload a recording
                    </span>
                    <span className="text-[10px] text-gray-500">
                      Supports Voice Memos (.m4a), .mp3, .wav, .webm
                    </span>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <p className="text-[11px] text-gray-500 bg-amber-50 border border-amber-200 rounded p-2">
                    {isPaused
                      ? '⏸️ Recording paused. Tap Resume to continue or Stop & Summarize.'
                      : captureMode === 'meet'
                      ? '🔴 Capturing Google Meet tab audio + your mic...'
                      : '🔴 Listening... Screen Wake Lock is active so your device stays awake.'}
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleTogglePause}
                      className="flex-1 bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 py-2 rounded-lg text-xs font-bold transition"
                    >
                      {isPaused ? '▶️ Resume' : '⏸️ Pause'}
                    </button>
                    <button
                      type="button"
                      onClick={handleStopRecording}
                      className="flex-1 bg-[#5B7049] hover:bg-[#465638] text-white py-2 rounded-lg text-xs font-bold shadow-sm transition"
                    >
                      ✓ Stop & Summarize
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleCancelRecording}
                    className="text-[11px] text-red-600 font-bold hover:underline self-center pt-1"
                  >
                    Discard Recording
                  </button>
                </div>
              )}
            </div>

            {/* SAVED MEETINGS HISTORY */}
            <div className="bg-white p-4 rounded-lg border border-gray-200 shadow-xs flex flex-col gap-2.5 max-h-[480px] overflow-y-auto">
              <div className="flex justify-between items-center border-b border-gray-100 pb-2">
                <h3 className="font-bold text-xs uppercase tracking-wider text-gray-500">
                  Saved Meetings ({meetings.length})
                </h3>
              </div>

              {isLoadingMeetings ? (
                <p className="text-xs text-gray-400 italic py-4 text-center">Loading meeting history...</p>
              ) : meetings.length === 0 ? (
                <p className="text-xs text-gray-400 italic py-4 text-center">
                  No meetings recorded yet. Start a recording or upload a voice memo above.
                </p>
              ) : (
                meetings.map(mtg => {
                  const isSelected = mtg.id === selectedMeetingId;
                  const actionsCount = Array.isArray(mtg.action_items) ? mtg.action_items.length : 0;
                  const dateLabel = mtg.created_at
                    ? new Date(mtg.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                    : '';

                  return (
                    <div
                      key={mtg.id}
                      onClick={() => setSelectedMeetingId(mtg.id)}
                      className={`p-3 rounded-lg border cursor-pointer transition flex flex-col gap-1 ${
                        isSelected
                          ? 'bg-[#F4F3ED] border-[#5B7049] ring-1 ring-[#5B7049]/40'
                          : 'bg-gray-50 border-gray-200 hover:bg-gray-100'
                      }`}
                    >
                      <div className="flex justify-between items-start gap-2">
                        <span className="font-bold text-xs text-gray-900 leading-snug">{mtg.title}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteMeeting(mtg);
                          }}
                          className="text-[10px] text-gray-400 hover:text-red-600 font-bold shrink-0"
                          title="Delete meeting notes"
                        >
                          ✕
                        </button>
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-gray-500">
                        <span>{dateLabel} • {mtg.created_by}</span>
                        <span className="font-bold text-[#5B7049]">
                          {actionsCount} item{actionsCount === 1 ? '' : 's'}
                          {mtg.duration_seconds > 0 ? ` • ${formatSeconds(mtg.duration_seconds)}` : ''}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: SELECTED MEETING NOTES & ACTION ITEMS */}
          <div className="lg:col-span-8 bg-white rounded-lg border border-gray-200 shadow-xs p-5 flex flex-col gap-4 min-h-[540px]">
            {!selectedMeeting ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center text-gray-400 gap-2 py-12">
                <span className="text-4xl">🎙️</span>
                <h3 className="font-serif font-bold text-lg text-gray-700">Gemini Meeting Note Taker</h3>
                <p className="text-xs max-w-md text-gray-500">
                  Record an in-person meeting, capture a Google Meet tab, or upload a voice memo. Gemini will summarize the discussion, extract editable action items ready to push onto your Tasky board, and keep the speaker-separated transcript tucked away in its own tab.
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-gray-200 pb-3">
                  <div>
                    <h2 className="text-xl font-serif font-bold text-gray-900">{selectedMeeting.title}</h2>
                    <span className="text-[11px] text-gray-500">
                      Recorded by <strong>{selectedMeeting.created_by}</strong>
                      {selectedMeeting.created_at
                        ? ` on ${new Date(selectedMeeting.created_at).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`
                        : ''}
                      {selectedMeeting.duration_seconds > 0 ? ` • Duration: ${formatSeconds(selectedMeeting.duration_seconds)}` : ''}
                    </span>
                  </div>

                  <div className="flex bg-gray-100 p-1 rounded-lg border border-gray-200 shrink-0">
                    <button
                      type="button"
                      onClick={() => setDetailTab('summary')}
                      className={`px-3 py-1.5 text-xs font-bold rounded transition ${
                        detailTab === 'summary' ? 'bg-white text-gray-900 shadow-2xs' : 'text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      📋 Summary & Tasks ({editableItems.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailTab('transcript')}
                      className={`px-3 py-1.5 text-xs font-bold rounded transition ${
                        detailTab === 'transcript' ? 'bg-white text-gray-900 shadow-2xs' : 'text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      📝 Raw Transcript
                    </button>
                  </div>
                </div>

                {detailTab === 'summary' ? (
                  <div className="flex flex-col gap-5 overflow-y-auto pr-1">
                    {/* EXECUTIVE SUMMARY */}
                    <div className="bg-[#F4F3ED] p-4 rounded-lg border border-gray-200 flex flex-col gap-2">
                      <div className="flex justify-between items-center">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-gray-700">
                          ✨ Meeting Summary
                        </h3>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(selectedMeeting.summary || '');
                            alert('Summary copied to clipboard.');
                          }}
                          className="text-[11px] font-bold text-blue-700 hover:underline"
                        >
                          Copy Summary
                        </button>
                      </div>
                      <div className="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed">
                        {selectedMeeting.summary || 'No summary generated.'}
                      </div>
                    </div>

                    {/* SUGGESTED ACTION ITEMS -> TASKY */}
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-wrap justify-between items-center gap-2">
                        <div>
                          <h3 className="text-xs font-bold uppercase tracking-wider text-gray-700">
                            ⚡ Suggested Action Items
                          </h3>
                          <p className="text-[11px] text-gray-500">
                            Review, edit, or uncheck items below before deploying them to the Tasky board.
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleAddManualActionItem}
                            className="text-xs font-bold bg-gray-100 hover:bg-gray-200 text-gray-800 border border-gray-300 px-3 py-1.5 rounded transition"
                          >
                            + Add Item
                          </button>
                          <button
                            type="button"
                            disabled={isDeployingTasks || selectedCount === 0}
                            onClick={handleCreateSelectedTasks}
                            className="bg-[#5B7049] hover:bg-[#465638] text-white px-4 py-1.5 rounded text-xs font-bold shadow-sm transition disabled:opacity-40"
                          >
                            {isDeployingTasks
                              ? 'Creating Tasks...'
                              : `✓ Create ${selectedCount} Selected Task${selectedCount === 1 ? '' : 's'}`}
                          </button>
                        </div>
                      </div>

                      {editableItems.length === 0 ? (
                        <p className="text-xs text-gray-400 italic bg-gray-50 p-4 rounded border border-gray-200 text-center">
                          No actionable tasks were detected in this meeting. Click "+ Add Item" if you want to create one manually.
                        </p>
                      ) : (
                        <div className="flex flex-col gap-2.5">
                          {editableItems.map((item) => (
                            <div
                              key={item.id}
                              className={`p-3 rounded-lg border transition flex flex-col gap-2 text-xs ${
                                item.created
                                  ? 'bg-emerald-50/60 border-emerald-200 opacity-75'
                                  : item.selected
                                  ? 'bg-white border-[#5B7049]/50 shadow-2xs'
                                  : 'bg-gray-50 border-gray-200 opacity-65'
                              }`}
                            >
                              <div className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  disabled={item.created}
                                  checked={item.selected}
                                  onChange={(e) => handleUpdateEditableItem(item.id, 'selected', e.target.checked)}
                                  className="accent-[#5B7049] w-4 h-4 cursor-pointer shrink-0"
                                />
                                <input
                                  type="text"
                                  disabled={item.created}
                                  value={item.title}
                                  onChange={(e) => handleUpdateEditableItem(item.id, 'title', e.target.value)}
                                  placeholder="Task Title..."
                                  className="flex-1 p-1.5 font-bold text-gray-900 border border-gray-300 rounded bg-white disabled:bg-transparent disabled:border-transparent"
                                />
                                {item.created && (
                                  <span className="bg-emerald-100 text-emerald-800 border border-emerald-300 px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0">
                                    ✓ Created in Tasky
                                  </span>
                                )}
                              </div>

                              <textarea
                                rows={2}
                                disabled={item.created}
                                value={item.description}
                                onChange={(e) => handleUpdateEditableItem(item.id, 'description', e.target.value)}
                                placeholder="Task details / notes..."
                                className="w-full p-1.5 text-xs text-gray-700 border border-gray-200 rounded bg-gray-50 focus:bg-white disabled:bg-transparent disabled:border-transparent ml-0 sm:ml-6 sm:w-[calc(100%-1.5rem)]"
                              />

                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:ml-6">
                                <select
                                  disabled={item.created}
                                  value={item.assignee}
                                  onChange={(e) => handleUpdateEditableItem(item.id, 'assignee', e.target.value)}
                                  className="p-1.5 border border-gray-300 rounded bg-white text-xs font-semibold disabled:opacity-60"
                                >
                                  <option value="">Unassigned (Backlog)</option>
                                  {teamMembers.map(m => (
                                    <option key={m.id} value={m.name}>{m.name}</option>
                                  ))}
                                </select>

                                <select
                                  disabled={item.created}
                                  value={item.company}
                                  onChange={(e) => handleUpdateEditableItem(item.id, 'company', e.target.value)}
                                  className="p-1.5 border border-gray-300 rounded bg-white text-xs font-semibold disabled:opacity-60"
                                >
                                  {masterCompanyList.map(c => (
                                    <option key={c} value={c}>{c}</option>
                                  ))}
                                </select>

                                <select
                                  disabled={item.created}
                                  value={item.priority}
                                  onChange={(e) => handleUpdateEditableItem(item.id, 'priority', e.target.value)}
                                  className="p-1.5 border border-gray-300 rounded bg-white text-xs font-semibold disabled:opacity-60"
                                >
                                  <option value="Standard">Standard</option>
                                  <option value="High">High Priority</option>
                                </select>

                                <input
                                  type="date"
                                  disabled={item.created}
                                  value={item.date}
                                  onChange={(e) => handleUpdateEditableItem(item.id, 'date', e.target.value)}
                                  className="p-1.5 border border-gray-300 rounded bg-white text-xs font-semibold disabled:opacity-60"
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  /* CLEAN SPEAKER-SEPARATED RAW TRANSCRIPT TAB */
                  <div className="flex flex-col gap-3 flex-1 overflow-hidden">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <input
                        type="text"
                        value={transcriptSearch}
                        onChange={(e) => setTranscriptSearch(e.target.value)}
                        placeholder="🔍 Filter transcript by speaker or keyword..."
                        className="flex-1 min-w-[200px] p-2 text-xs border border-gray-300 rounded bg-gray-50 focus:bg-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const formattedCopy = parsedTranscriptTurns
                            .map(t => (t.speaker ? `${t.speaker}: ${t.text}` : t.text))
                            .join('\n\n');
                          navigator.clipboard.writeText(formattedCopy);
                          alert('Formatted transcript copied to clipboard.');
                        }}
                        className="text-xs font-bold bg-gray-100 hover:bg-gray-200 text-gray-800 border border-gray-300 px-3 py-2 rounded transition shrink-0"
                      >
                        📋 Copy Full Transcript
                      </button>
                    </div>

                    <div className="flex-1 bg-gray-50 border border-gray-200 rounded-lg p-4 overflow-y-auto max-h-[460px] flex flex-col gap-3">
                      {filteredTranscriptTurns.length === 0 ? (
                        <p className="text-xs text-gray-400 italic text-center py-6">
                          {transcriptSearch.trim()
                            ? `No dialogue matching "${transcriptSearch}".`
                            : 'No transcript available.'}
                        </p>
                      ) : (
                        filteredTranscriptTurns.map((turn, idx) => (
                          <div
                            key={idx}
                            className="bg-white p-3 rounded-lg border border-gray-200/80 shadow-2xs text-xs leading-relaxed"
                          >
                            {turn.speaker && (
                              <span className="inline-block font-bold text-[11px] uppercase tracking-wider text-[#5B7049] mb-1">
                                {turn.speaker}
                              </span>
                            )}
                            <p className="text-gray-800 whitespace-pre-wrap">{turn.text}</p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* TOOL 2: RECEIPT-TO-SLACK SCANNER */}
      {activeTool === 'receipt-scanner' && canUseReceiptScanner && (
        <ReceiptScannerTool
          userRole={userRole}
          currentUserName={currentUserName}
          masterCompanyList={masterCompanyList}
          companiesData={companiesData}
        />
      )}
    </div>
  );
}