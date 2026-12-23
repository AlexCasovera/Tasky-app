// src/components/ToolsHub.tsx
// @ts-nocheck
import React, { useState, useEffect, useRef } from 'react';
import { supabase } from '../supabaseClient';
import { API_BASE_URL, mapToDb, timeToDecimal, decimalToTimeString, formatTimeLabel } from '../utils';
import ReceiptScannerTool from './ReceiptScannerTool';

const CLOUDFLARE_WORKER_URL = 'https://tasky-api.alejandro30425.workers.dev';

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

// Repairs split "Adrian\n\nR.:" lines and keeps full speaker names on a single badge
function parseTranscriptTurns(rawText) {
  if (!rawText || !rawText.trim()) return [];

  const repaired = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\b([A-Z][a-zA-Z'-]+)\n+([A-Z]\.):/g, '$1 $2:')
    .replace(
      /(?:^|\n+|(?<=[.!?])\s+)(?=(?:Speaker\s+\d+|[A-Z][a-zA-Z0-9'-]+(?:\s+[A-Z][a-zA-Z0-9.'-]*){0,2}):\s)/g,
      '\n\n'
    );

  return repaired
    .split(/\n{2,}/)
    .map(block => block.trim())
    .filter(Boolean)
    .map(block => {
      const match = block.match(/^((?:Speaker\s+\d+|[A-Z][a-zA-Z0-9'-]+(?:\s+[A-Z][a-zA-Z0-9.'-]*){0,2})):\s*(.*)$/s);
      if (match) {
        return { speaker: match[1].trim(), text: match[2].trim() };
      }
      return { speaker: '', text: block };
    });
}

function triggerRecordingInterruptedAlert(capturedSeconds) {
  const durationLabel = formatSeconds(capturedSeconds);
  const title = '⚠️ Meeting Recording Stopped';
  const body = `Your screen locked or Tasky moved to the background at ${durationLabel}. Audio captured up to that point was saved automatically.`;

  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready
          .then(reg => {
            if (reg?.showNotification) {
              reg.showNotification(title, { body, tag: 'tasky-recording-stopped' });
            } else {
              new Notification(title, { body });
            }
          })
          .catch(() => new Notification(title, { body }));
      } else {
        new Notification(title, { body });
      }
    }
  } catch {
    // Ignore notification errors on unsupported browsers
  }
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
  const currentUserId = currentProfile?.id || '';

  const [activeTool, setActiveTool] = useState(() =>
    canUseMeetingNotes ? 'meeting-notes' : 'receipt-scanner'
  );

  // Saved Meetings State (strictly scoped to owner + explicitly shared users)
  const [meetings, setMeetings] = useState([]);
  const [selectedMeetingId, setSelectedMeetingId] = useState(null);
  const [detailTab, setDetailTab] = useState('summary');
  const [transcriptSearch, setTranscriptSearch] = useState('');
  const [isLoadingMeetings, setIsLoadingMeetings] = useState(true);
  const [shareTargetId, setShareTargetId] = useState('');
  const [isUpdatingShare, setIsUpdatingShare] = useState(false);

  // Recorder & Upload State
  const [captureMode, setCaptureMode] = useState('mic'); // 'mic' | 'meet'
  const [meetingTitleInput, setMeetingTitleInput] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [lockStopNotice, setLockStopNotice] = useState('');
  const [isUploadingAudio, setIsUploadingAudio] = useState(false);
  const [isDraggingAudio, setIsDraggingAudio] = useState(false);
  const [isReanalyzingId, setIsReanalyzingId] = useState(null);
  const [activeJobIds, setActiveJobIds] = useState({});
  const [nowTick, setNowTick] = useState(Date.now());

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
  const captureModeRef = useRef('mic');

  useEffect(() => {
    captureModeRef.current = captureMode;
  }, [captureMode]);

  const isMeetingOwner = (row) => {
    if (!row) return false;
    if (currentUserId && row.user_id) {
      return String(row.user_id) === String(currentUserId);
    }
    return Boolean(currentUserName && row.created_by === currentUserName);
  };

  const canAccessMeeting = (row) => {
    if (!row) return false;
    if (isMeetingOwner(row)) return true;
    const sharedArr = Array.isArray(row.shared_with) ? row.shared_with : [];
    return Boolean(currentUserId && sharedArr.some(id => String(id) === String(currentUserId)));
  };

  const isUnreadShared = (row) => {
    if (!row || !currentUserId) return false;
    const unreadArr = Array.isArray(row.unread_shared_with) ? row.unread_shared_with : [];
    return unreadArr.some(id => String(id) === String(currentUserId));
  };

  const handleMarkMeetingRead = async (mtg) => {
    if (!mtg || !isUnreadShared(mtg)) return;
    const currentUnread = Array.isArray(mtg.unread_shared_with) ? mtg.unread_shared_with : [];
    const updatedUnread = currentUnread.filter(id => String(id) !== String(currentUserId));

    setMeetings(prev =>
      prev.map(m => (m.id === mtg.id ? { ...m, unread_shared_with: updatedUnread } : m))
    );

    await supabase
      .from('meeting_notes')
      .update({ unread_shared_with: updatedUnread })
      .eq('id', mtg.id);
  };

  const fetchMeetings = async () => {
    if (!currentUserId && !currentUserName) {
      setMeetings([]);
      setIsLoadingMeetings(false);
      return;
    }

    setIsLoadingMeetings(true);
    try {
      let query = supabase
        .from('meeting_notes')
        .select('*')
        .order('created_at', { ascending: false });

      if (currentUserId) {
        query = query.or(`user_id.eq.${currentUserId},shared_with.cs.{${currentUserId}}`);
      } else {
        query = query.eq('created_by', currentUserName);
      }

      const { data, error } = await query;
      if (!error && data) {
        const accessibleMeetings = data.filter(canAccessMeeting);
        setMeetings(accessibleMeetings);
        if (!selectedMeetingId && accessibleMeetings.length > 0) {
          setSelectedMeetingId(accessibleMeetings[0].id);
        }
      }
    } finally {
      setIsLoadingMeetings(false);
    }
  };

  useEffect(() => {
    fetchMeetings();

    const channel = supabase
      .channel(`meeting-notes-private-${currentUserId || currentUserName}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'meeting_notes' },
        (payload) => {
          if (payload.eventType === 'UPDATE' && payload.new) {
            if (canAccessMeeting(payload.new)) {
              setMeetings(prev =>
                prev.some(m => m.id === payload.new.id)
                  ? prev.map(m => (m.id === payload.new.id ? payload.new : m))
                  : [payload.new, ...prev]
              );
            } else {
              setMeetings(prev => prev.filter(m => m.id !== payload.new.id));
            }
          } else if (payload.eventType === 'INSERT' && payload.new && canAccessMeeting(payload.new)) {
            setMeetings(prev =>
              prev.some(m => m.id === payload.new.id) ? prev : [payload.new, ...prev]
            );
          } else if (payload.eventType === 'DELETE' && payload.old) {
            setMeetings(prev => prev.filter(m => m.id !== payload.old.id));
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [currentUserId, currentUserName]);

  const hasProcessingMeetings =
    Object.keys(activeJobIds).length > 0 ||
    meetings.some(m => (m.status || 'completed') === 'processing');

  useEffect(() => {
    if (!hasProcessingMeetings) return;

    const tickInterval = setInterval(() => {
      setNowTick(Date.now());
    }, 1000);

    const pollInterval = setInterval(async () => {
      const processingIds = meetings
        .filter(m => (m.status || 'completed') === 'processing')
        .map(m => m.id);
      if (processingIds.length === 0) return;

      const { data } = await supabase
        .from('meeting_notes')
        .select('*')
        .in('id', processingIds);

      if (data && data.length > 0) {
        setMeetings(prev =>
          prev.map(m => {
            const fresh = data.find(d => d.id === m.id && canAccessMeeting(d));
            return fresh ? fresh : m;
          })
        );
      }
    }, 6000);

    return () => {
      clearInterval(tickInterval);
      clearInterval(pollInterval);
    };
  }, [hasProcessingMeetings, meetings]);

  const selectedMeeting = meetings.find(m => m.id === selectedMeetingId) || null;
  const selectedIsOwner = isMeetingOwner(selectedMeeting);

  useEffect(() => {
    if (!selectedMeeting) {
      setEditableItems([]);
      return;
    }
    const rawItems = Array.isArray(selectedMeeting.action_items) ? selectedMeeting.action_items : [];
    const defaultComp = masterCompanyList[0] || '';
    const todayStr = formatDateKey(new Date());

    setEditableItems(
      rawItems.map((item, idx) => {
        const initialAssignees = Array.isArray(item.assignees)
          ? item.assignees.filter(Boolean)
          : (item.assignee || item.suggested_assignee)
          ? [item.assignee || item.suggested_assignee]
          : [];

        return {
          id: item.id || `act-${idx}`,
          selected: !item.created,
          created: Boolean(item.created),
          title: item.title || '',
          description: item.description || '',
          assignee: initialAssignees[0] || '',
          assignees: initialAssignees,
          company: item.company || item.suggested_company || defaultComp,
          priority: item.priority === 'High' ? 'High' : 'Standard',
          date: item.date || item.suggested_date || todayStr,
          time: item.time || item.suggested_time || '',
          model_used: item.model_used || ''
        };
      })
    );
    setDetailTab('summary');
    setTranscriptSearch('');
    setShareTargetId('');
  }, [selectedMeeting?.id, selectedMeeting?.status, selectedMeeting?.summary]);

  const handleShareMeeting = async () => {
    if (!selectedMeeting || !selectedIsOwner || !shareTargetId) return;

    const currentShared = Array.isArray(selectedMeeting.shared_with) ? selectedMeeting.shared_with : [];
    if (currentShared.includes(shareTargetId)) {
      setShareTargetId('');
      return;
    }

    const targetMember = teamMembers.find(m => String(m.id) === String(shareTargetId));
    if (!targetMember) return;

    setIsUpdatingShare(true);
    try {
      const updatedShared = [...currentShared, shareTargetId];
      const currentUnread = Array.isArray(selectedMeeting.unread_shared_with)
        ? selectedMeeting.unread_shared_with
        : [];
      const updatedUnread = currentUnread.includes(shareTargetId)
        ? currentUnread
        : [...currentUnread, shareTargetId];

      const { error } = await supabase
        .from('meeting_notes')
        .update({ shared_with: updatedShared, unread_shared_with: updatedUnread })
        .eq('id', selectedMeeting.id);

      if (error) throw error;

      setMeetings(prev =>
        prev.map(m =>
          m.id === selectedMeeting.id
            ? { ...m, shared_with: updatedShared, unread_shared_with: updatedUnread }
            : m
        )
      );
      setShareTargetId('');

      if (typeof dispatchNotification === 'function') {
        dispatchNotification(
          'userName',
          targetMember.name,
          'new_task',
          `🤝 ${currentUserName} shared meeting notes with you: "${selectedMeeting.title}"`,
          '🤝 Meeting Notes Shared',
          `${currentUserName} shared "${selectedMeeting.title}" with you in Tasky Tools.`,
          null,
          null
        );
      }
    } catch (err) {
      alert(`Could not share meeting: ${err.message}`);
    } finally {
      setIsUpdatingShare(false);
    }
  };

  const handleUnshareMeeting = async (memberIdToRemove) => {
    if (!selectedMeeting || !selectedIsOwner) return;

    const currentShared = Array.isArray(selectedMeeting.shared_with) ? selectedMeeting.shared_with : [];
    const updatedShared = currentShared.filter(id => String(id) !== String(memberIdToRemove));
    const currentUnread = Array.isArray(selectedMeeting.unread_shared_with)
      ? selectedMeeting.unread_shared_with
      : [];
    const updatedUnread = currentUnread.filter(id => String(id) !== String(memberIdToRemove));

    setIsUpdatingShare(true);
    try {
      const { error } = await supabase
        .from('meeting_notes')
        .update({ shared_with: updatedShared, unread_shared_with: updatedUnread })
        .eq('id', selectedMeeting.id);

      if (error) throw error;

      setMeetings(prev =>
        prev.map(m =>
          m.id === selectedMeeting.id
            ? { ...m, shared_with: updatedShared, unread_shared_with: updatedUnread }
            : m
        )
      );
    } catch (err) {
      alert(`Could not remove access: ${err.message}`);
    } finally {
      setIsUpdatingShare(false);
    }
  };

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

  // Instant iPhone/mobile lock-screen auto-stop & alert so the timer never falsely keeps running
  useEffect(() => {
    if (!isRecording) return;

    const handleVisibilityInterrupt = () => {
      if (document.visibilityState === 'hidden' && captureModeRef.current === 'mic') {
        const rec = mediaRecorderRef.current;
        if (rec && rec.state !== 'inactive') {
          const stoppedAt = durationSnapshotRef.current;
          setLockStopNotice(
            `⚠️ Recording automatically stopped & saved at ${formatSeconds(stoppedAt)} because your screen locked or Tasky moved to the background.`
          );
          triggerRecordingInterruptedAlert(stoppedAt);
          setIsRecording(false);
          setIsPaused(false);
          rec.stop();
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityInterrupt);
    return () => document.removeEventListener('visibilitychange', handleVisibilityInterrupt);
  }, [isRecording]);

  useEffect(() => {
    return () => cleanupMediaResources();
  }, []);

  const handleStartRecording = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return alert('Microphone recording is not supported in this browser. You can still upload an audio file below.');
    }

    setLockStopNotice('');

    try {
      let recordStream;
      const activeStreams = [];

      if (captureMode === 'meet') {
        if (!navigator.mediaDevices.getDisplayMedia) {
          return alert('Tab/system audio capture is only supported on desktop Chrome/Edge. Switch to "In-Person Mic" on mobile.');
        }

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

        systemAudioTracks[0].onended = () => {
          if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            handleStopRecording();
          }
        };

        recordStream = dest.stream;
      } else {
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        activeStreams.push(micStream);

        const micTrack = micStream.getAudioTracks()[0];
        if (micTrack) {
          micTrack.onended = () => {
            const rec = mediaRecorderRef.current;
            if (rec && rec.state !== 'inactive') {
              const stoppedAt = durationSnapshotRef.current;
              setLockStopNotice(
                `⚠️ Microphone stream ended at ${formatSeconds(stoppedAt)} (screen lock, phone call, or Bluetooth switch). Captured audio was saved automatically.`
              );
              triggerRecordingInterruptedAlert(stoppedAt);
              setIsRecording(false);
              setIsPaused(false);
              rec.stop();
            }
          };
        }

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
        chosenType ? { mimeType: chosenType, audioBitsPerSecond: 24000 } : undefined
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

        await uploadAndQueueBackgroundAnalysis(recordedFile, durationSnapshotRef.current);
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

  const triggerBackgroundGeminiJob = (jobPayload) => {
    setActiveJobIds(prev => ({ ...prev, [jobPayload.meetingId]: Date.now() }));

    (async () => {
      try {
        let res;
        try {
          res = await fetch(`${API_BASE_URL}/api/meeting-notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(jobPayload)
          });
          if (res.status === 404) throw new Error('Primary endpoint 404');
        } catch {
          res = await fetch('/api/meeting-notes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(jobPayload)
          });
        }

        const rawText = await res.text();
        let data;
        try {
          data = JSON.parse(rawText);
        } catch {
          throw new Error(`Server returned HTTP ${res.status}`);
        }

        if (!res.ok) throw new Error(data.error || 'Meeting analysis failed.');

        const completedUpdates = {
          title: data.suggestedTitle || jobPayload.meetingTitle || 'Meeting Notes',
          status: 'completed',
          summary: data.summary || '',
          action_items: data.actionItems || [],
          transcript: data.transcript || '',
          model_used: data.modelUsed || '',
          audio_url: null,
          storage_path: null
        };

        await supabase
          .from('meeting_notes')
          .update(completedUpdates)
          .eq('id', jobPayload.meetingId);

        setMeetings(prev =>
          prev.map(m =>
            m.id === jobPayload.meetingId
              ? { ...m, ...completedUpdates }
              : m
          )
        );
      } catch (err) {
        setMeetings(prev =>
          prev.map(m =>
            m.id === jobPayload.meetingId
              ? {
                  ...m,
                  status: 'failed',
                  summary: `⚠️ Processing error: ${err.message}`
                }
              : m
          )
        );
      } finally {
        setActiveJobIds(prev => {
          const copy = { ...prev };
          delete copy[jobPayload.meetingId];
          return copy;
        });
      }
    })();
  };

  const uploadAndQueueBackgroundAnalysis = async (file, durationSec = 0) => {
    if (!file) return;
    setIsUploadingAudio(true);

    const ext = (file.name?.split('.').pop() || 'webm').toLowerCase();
    const contentType = file.type || (ext === 'm4a' ? 'audio/mp4' : 'audio/webm');
    const safeFileName = `mtg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}.${ext}`;
    const snapTitle = meetingTitleInput.trim();
    const snapCreator = currentUserName || 'Team Member';

    try {
      // Upload directly to Cloudflare R2 temporary pass-through bucket (bypasses Supabase 50 MB limit)
      const uploadRes = await fetch(
        `${CLOUDFLARE_WORKER_URL}/upload-temp-audio?name=${encodeURIComponent(safeFileName)}&type=${encodeURIComponent(contentType)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': contentType },
          body: file
        }
      );

      const uploadText = await uploadRes.text();
      let uploadData;
      try {
        uploadData = JSON.parse(uploadText);
      } catch {
        throw new Error(`Audio upload failed (HTTP ${uploadRes.status})`);
      }

      if (!uploadRes.ok || !uploadData.audioUrl || !uploadData.key) {
        throw new Error(`Audio upload failed: ${uploadData.error || 'Unknown R2 upload error'}`);
      }

      const audioUrl = uploadData.audioUrl;
      const storagePath = uploadData.key;

      const draftTitle =
        snapTitle ||
        `Meeting Recording (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;

      const pendingRecord = {
        id: `mtg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        user_id: currentUserId || undefined,
        shared_with: [],
        unread_shared_with: [],
        title: draftTitle,
        created_by: snapCreator,
        duration_seconds: durationSec,
        status: 'processing',
        summary: '⏳ Gemini is transcribing and summarizing this meeting in the background. You can safely switch tabs or leave this page—you will be notified when it finishes.',
        action_items: [],
        transcript: '',
        audio_url: audioUrl,
        storage_path: storagePath
      };

      const { data: insertedRow, error: dbErr } = await supabase
        .from('meeting_notes')
        .insert(pendingRecord)
        .select()
        .single();

      if (dbErr) throw new Error(`Database save failed: ${dbErr.message}`);

      const savedRecord = insertedRow || pendingRecord;

      setMeetingTitleInput('');
      setElapsedSeconds(0);
      setMeetings(prev => [savedRecord, ...prev]);
      setSelectedMeetingId(savedRecord.id);

      triggerBackgroundGeminiJob({
        meetingId: savedRecord.id,
        createdBy: snapCreator,
        audioUrl,
        mimeType: contentType,
        storagePath,
        meetingTitle: snapTitle,
        teamMembers: teamMembers.map(m => m.name),
        companies: masterCompanyList,
        todayDate: formatDateKey(new Date())
      });
    } catch (err) {
      alert(`Meeting Upload Error: ${err.message}`);
    } finally {
      setIsUploadingAudio(false);
      if (audioInputRef.current) audioInputRef.current.value = '';
    }
  };

  const handleRetryMeetingAnalysis = async (mtg) => {
    if (!mtg.audio_url) {
      return alert('The temporary audio file for this meeting was already cleaned up.');
    }

    await supabase
      .from('meeting_notes')
      .update({
        status: 'processing',
        summary: '⏳ Retrying Gemini analysis in the background...'
      })
      .eq('id', mtg.id);

    setMeetings(prev =>
      prev.map(m =>
        m.id === mtg.id
          ? { ...m, status: 'processing', summary: '⏳ Retrying Gemini analysis in the background...' }
          : m
      )
    );

    triggerBackgroundGeminiJob({
      meetingId: mtg.id,
      createdBy: mtg.created_by || currentUserName,
      audioUrl: mtg.audio_url,
      mimeType: 'audio/webm',
      storagePath: mtg.storage_path || '',
      meetingTitle: mtg.title,
      teamMembers: teamMembers.map(m => m.name),
      companies: masterCompanyList,
      todayDate: formatDateKey(new Date())
    });
  };

  const handleReanalyzeTranscript = async (mtg) => {
    if (!mtg?.transcript || !mtg.transcript.trim()) {
      return alert('No transcript is available on this meeting to re-analyze.');
    }

    const existingModel =
      mtg.model_used ||
      (Array.isArray(mtg.action_items)
        ? mtg.action_items.find(a => a?.model_used)?.model_used || ''
        : '');

    const isAlreadyTopTier =
      existingModel.includes('gemini-4-hydrogen') || existingModel.includes('gemini-4-carbon');

    if (isAlreadyTopTier) {
      const proceed = window.confirm(
        `This meeting was already processed using your top-tier model (${existingModel}).\n\nDo you still want to re-run the analysis?`
      );
      if (!proceed) return;
    }

    setIsReanalyzingId(mtg.id);
    try {
      const payload = {
        meetingId: mtg.id,
        createdBy: mtg.created_by || currentUserName,
        reanalyzeTranscript: true,
        existingTranscript: mtg.transcript,
        meetingTitle: mtg.title,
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
        throw new Error(`Server returned HTTP ${res.status}`);
      }

      if (!res.ok) throw new Error(data.error || 'Transcript re-analysis failed.');

      const updatedFields = {
        summary: data.summary || '',
        action_items: data.actionItems || [],
        transcript: data.transcript || mtg.transcript,
        model_used: data.modelUsed || mtg.model_used || ''
      };

      await supabase
        .from('meeting_notes')
        .update(updatedFields)
        .eq('id', mtg.id);

      setMeetings(prev =>
        prev.map(m => (m.id === mtg.id ? { ...m, ...updatedFields } : m))
      );
    } catch (err) {
      alert(`Re-analysis error: ${err.message}`);
    } finally {
      setIsReanalyzingId(null);
    }
  };

  const handleUpdateEditableItem = (id, field, value) => {
    setEditableItems(prev => prev.map(item => (item.id === id ? { ...item, [field]: value } : item)));
  };

  const handleAddItemAssignee = (itemId, memberName) => {
    if (!memberName) return;
    setEditableItems(prev =>
      prev.map(item => {
        if (item.id !== itemId) return item;
        const existing = Array.isArray(item.assignees) ? item.assignees : [];
        if (existing.includes(memberName)) return item;
        const next = [...existing, memberName];
        return { ...item, assignees: next, assignee: next[0] || '' };
      })
    );
  };

  const handleRemoveItemAssignee = (itemId, memberName) => {
    setEditableItems(prev =>
      prev.map(item => {
        if (item.id !== itemId) return item;
        const next = (item.assignees || []).filter(n => n !== memberName);
        return { ...item, assignees: next, assignee: next[0] || '' };
      })
    );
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
        assignees: [],
        company: masterCompanyList[0] || '',
        priority: 'Standard',
        date: formatDateKey(new Date()),
        time: '',
        model_used: ''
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
        const assigneesArr = Array.isArray(item.assignees)
          ? item.assignees.filter(Boolean)
          : (item.assignee ? [item.assignee] : []);
        const comp = item.company || masterCompanyList[0] || '';

        const cleanStartTime = (item.time || '').trim();
        const isTimed = /^\d{2}:\d{2}$/.test(cleanStartTime);
        const startDec = isTimed ? timeToDecimal(cleanStartTime) : null;
        const dur = isTimed ? 1 : null;
        const endStr = isTimed ? decimalToTimeString(Math.min(23.75, startDec + 1)) : null;
        const computedTimeLabel = isTimed ? formatTimeLabel(cleanStartTime, endStr) : 'All-Day';

        const newTask = {
          id: `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          title: item.title.trim(),
          desc: item.description.trim() || `Action item from meeting: "${selectedMeeting.title}"`,
          company: comp,
          assignees: assigneesArr,
          date: item.date || formatDateKey(new Date()),
          endDate: null,
          startTime: isTimed ? cleanStartTime : null,
          endTime: endStr,
          startHour: startDec,
          duration: dur,
          timeLabel: computedTimeLabel,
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
          type: isTimed ? 'timed' : 'flexible',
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
            `🎙️ New Task from Meeting "${selectedMeeting.title}": "${newTask.title}" (${comp}${isTimed ? ` @ ${computedTimeLabel}` : ''})`,
            '🎙️ New Meeting Action Item',
            `You were assigned "${newTask.title}"${isTimed ? ` at ${computedTimeLabel}` : ''} from "${selectedMeeting.title}".`,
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
        assignees: item.assignees || [],
        suggested_assignee: (item.assignees && item.assignees[0]) || item.assignee || '',
        suggested_company: item.company,
        priority: item.priority,
        suggested_date: item.date,
        suggested_time: item.time || '',
        created: item.created,
        model_used: item.model_used || ''
      }));

      if (selectedIsOwner) {
        await supabase
          .from('meeting_notes')
          .update({ action_items: persistedActions })
          .eq('id', selectedMeeting.id);
      }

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
    if (!isMeetingOwner(meeting)) return;
    if (!window.confirm(`Delete meeting notes "${meeting.title}"?`)) return;
    if (meeting.storage_path) {
      if (meeting.storage_path.startsWith('temp-meetings/')) {
        fetch(`${CLOUDFLARE_WORKER_URL}/delete-temp-audio`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: meeting.storage_path })
        }).catch(() => {});
      } else {
        supabase.storage.from('task-proofs').remove([meeting.storage_path]).catch(() => {});
      }
    }
    await supabase.from('meeting_notes').delete().eq('id', meeting.id);
    const remaining = meetings.filter(m => m.id !== meeting.id);
    setMeetings(remaining);
    if (selectedMeetingId === meeting.id) {
      setSelectedMeetingId(remaining[0]?.id || null);
    }
  };

  const selectedCount = editableItems.filter(i => i.selected && !i.created && i.title.trim()).length;

  const selectedMeetingModel = selectedMeeting
    ? (selectedMeeting.model_used ||
        (Array.isArray(selectedMeeting.action_items)
          ? selectedMeeting.action_items.find(a => a?.model_used)?.model_used || ''
          : ''))
    : '';

  const parsedTranscriptTurns = selectedMeeting
    ? parseTranscriptTurns(selectedMeeting.transcript || '')
    : [];

  const filteredTranscriptTurns = transcriptSearch.trim()
    ? parsedTranscriptTurns.filter(t =>
        `${t.speaker} ${t.text}`.toLowerCase().includes(transcriptSearch.toLowerCase())
      )
    : parsedTranscriptTurns;

  const sharedWithIds = Array.isArray(selectedMeeting?.shared_with) ? selectedMeeting.shared_with : [];
  const availableToShare = teamMembers.filter(
    m =>
      String(m.id) !== String(currentUserId) &&
      !sharedWithIds.some(sid => String(sid) === String(m.id)) &&
      (m.role === 'admin' || m.meetingNotesAccess)
  );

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

              {lockStopNotice && (
                <div className="bg-amber-50 border border-amber-400 text-amber-950 rounded-lg p-2.5 text-[11px] font-semibold flex items-start justify-between gap-2">
                  <span>{lockStopNotice}</span>
                  <button
                    type="button"
                    onClick={() => setLockStopNotice('')}
                    className="text-amber-800 hover:text-black font-bold shrink-0"
                  >
                    ✕
                  </button>
                </div>
              )}

              <input
                type="text"
                value={meetingTitleInput}
                onChange={(e) => setMeetingTitleInput(e.target.value)}
                disabled={isUploadingAudio}
                placeholder="Meeting Title (optional — AI can name it)"
                className="w-full p-2 text-xs border border-gray-300 rounded bg-gray-50 focus:bg-white focus:outline-none"
              />

              {!isRecording && !isUploadingAudio && (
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

              {!isRecording && !isUploadingAudio && captureMode === 'meet' && (
                <p className="text-[11px] text-blue-900 bg-blue-50 border border-blue-200 rounded p-2 leading-snug">
                  Select your <strong>Google Meet browser tab</strong> when prompted and turn ON <strong>"Also share tab audio"</strong> so Tasky captures both your mic and everyone on the call.
                </p>
              )}

              {isUploadingAudio ? (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-center flex flex-col items-center gap-1.5">
                  <span className="text-2xl animate-pulse">☁️</span>
                  <span className="text-xs font-bold text-blue-950">Saving audio & queuing background AI...</span>
                  <span className="text-[10px] text-blue-700">
                    Takes just a moment—once saved, you can leave this tab while Gemini summarizes.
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
                      if (e.dataTransfer.files?.[0]) uploadAndQueueBackgroundAnalysis(e.dataTransfer.files[0], 0);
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
                      accept="audio/*,.m4a,.mp3,.mp4,.aac,.wav,.webm,.ogg"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.[0]) uploadAndQueueBackgroundAnalysis(e.target.files[0], 0);
                      }}
                    />
                    <span className="text-xs font-bold text-gray-700 block">
                      📁 Or upload / drop a Voice Memo
                    </span>
                    <span className="text-[10px] text-gray-500">
                      Record with screen off in Apple Voice Memos (.m4a), .mp3, .wav, .webm
                    </span>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="text-[11px] text-amber-950 bg-amber-50 border border-amber-300 rounded p-2.5 leading-snug">
                    {isPaused ? (
                      <span>⏸️ Recording paused. Tap Resume to continue or Stop & Summarize.</span>
                    ) : captureMode === 'meet' ? (
                      <span>🔴 Capturing Google Meet tab audio + your mic...</span>
                    ) : (
                      <span>
                        📱 <strong>Keep screen awake:</strong> Screen Wake Lock is active, but pressing the iPhone lock button or switching apps will immediately stop & save recording.
                      </span>
                    )}
                  </div>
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

            {/* PRIVATE & SHARED MEETINGS HISTORY */}
            <div className="bg-white p-4 rounded-lg border border-gray-200 shadow-xs flex flex-col gap-2.5 max-h-[480px] overflow-y-auto">
              <div className="flex justify-between items-center border-b border-gray-100 pb-2">
                <div className="flex items-center gap-1.5">
                  <h3 className="font-bold text-xs uppercase tracking-wider text-gray-500">
                    My Meetings ({meetings.length})
                  </h3>
                  <span className="text-[9px] font-bold bg-gray-100 text-gray-600 border border-gray-200 px-1.5 py-0.5 rounded">
                    🔒 Private
                  </span>
                </div>
                <button
                  type="button"
                  onClick={fetchMeetings}
                  className="text-[10px] font-bold text-blue-600 hover:underline"
                  title="Refresh list"
                >
                  ↻ Refresh
                </button>
              </div>

              {isLoadingMeetings ? (
                <p className="text-xs text-gray-400 italic py-4 text-center">Loading your meeting history...</p>
              ) : meetings.length === 0 ? (
                <p className="text-xs text-gray-400 italic py-4 text-center">
                  No meetings recorded yet. Your notes are strictly private unless you share them.
                </p>
              ) : (
                meetings.map(mtg => {
                  const isSelected = mtg.id === selectedMeetingId;
                  const ownNote = isMeetingOwner(mtg);
                  const unreadShared = isUnreadShared(mtg);
                  const sharedCount = Array.isArray(mtg.shared_with) ? mtg.shared_with.length : 0;
                  const actionsCount = Array.isArray(mtg.action_items) ? mtg.action_items.length : 0;
                  const dateLabel = mtg.created_at
                    ? new Date(mtg.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                    : '';
                  const mtgStatus = mtg.status || 'completed';

                  return (
                    <div
                      key={mtg.id}
                      onClick={() => {
                        setSelectedMeetingId(mtg.id);
                        if (unreadShared) handleMarkMeetingRead(mtg);
                      }}
                      className={`p-3 rounded-lg border cursor-pointer transition flex flex-col gap-1 ${
                        isSelected
                          ? 'bg-[#F4F3ED] border-[#5B7049] ring-1 ring-[#5B7049]/40'
                          : unreadShared
                          ? 'bg-emerald-50 border-emerald-500 ring-2 ring-emerald-400/60 animate-pulse'
                          : 'bg-gray-50 border-gray-200 hover:bg-gray-100'
                      }`}
                    >
                      <div className="flex justify-between items-start gap-2">
                        <span className="font-bold text-xs text-gray-900 leading-snug">{mtg.title}</span>
                        {ownNote && (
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
                        )}
                      </div>

                      {!ownNote ? (
                        <span
                          className={`inline-block self-start text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                            unreadShared
                              ? 'bg-emerald-100 text-emerald-900 border-emerald-400'
                              : 'bg-blue-50 text-blue-800 border-blue-200'
                          }`}
                        >
                          {unreadShared ? `🟢 NEW • Shared by ${mtg.created_by}` : `🤝 Shared by ${mtg.created_by}`}
                        </span>
                      ) : sharedCount > 0 ? (
                        <span className="inline-block self-start text-[9px] font-bold bg-purple-50 text-purple-800 border border-purple-200 px-1.5 py-0.5 rounded">
                          👥 Shared with {sharedCount} {sharedCount === 1 ? 'person' : 'people'}
                        </span>
                      ) : null}

                      <div className="flex items-center justify-between text-[10px] text-gray-500">
                        <span>{dateLabel}</span>
                        {mtgStatus === 'processing' ? (
                          <span className="font-bold text-blue-700 animate-pulse">⏳ Processing...</span>
                        ) : mtgStatus === 'failed' ? (
                          <span className="font-bold text-red-600">⚠️ Failed</span>
                        ) : (
                          <span className="font-bold text-[#5B7049]">
                            {actionsCount} item{actionsCount === 1 ? '' : 's'}
                            {mtg.duration_seconds > 0 ? ` • ${formatSeconds(mtg.duration_seconds)}` : ''}
                          </span>
                        )}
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
                <h3 className="font-serif font-bold text-lg text-gray-700">Private Gemini Meeting Note Taker</h3>
                <p className="text-xs max-w-md text-gray-500">
                  Record an in-person meeting, capture a Google Meet tab, or upload a voice memo. Your notes and transcripts stay strictly private to your profile unless you explicitly share them.
                </p>
              </div>
            ) : selectedMeeting.status === 'processing' ? (() => {
              const jobStartedAt = activeJobIds[selectedMeeting.id];
              const isActivelyRunning = Boolean(jobStartedAt);
              const jobElapsedSec = isActivelyRunning
                ? Math.max(0, Math.floor((nowTick - jobStartedAt) / 1000))
                : 0;

              return (
                <div className="flex-1 flex flex-col items-center justify-center text-center gap-4 py-10 px-4">
                  <span className="text-4xl animate-pulse">✨</span>
                  <div>
                    <h3 className="font-serif font-bold text-xl text-gray-900">{selectedMeeting.title}</h3>
                    <div className="mt-1.5 flex items-center justify-center gap-2">
                      {isActivelyRunning ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 px-3 py-1 rounded-full">
                          <span className="w-2 h-2 rounded-full bg-emerald-600 animate-ping"></span>
                          Gemini AI Actively Processing • {formatSeconds(jobElapsedSec)}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300 px-3 py-1 rounded-full">
                          ⏳ Waiting in Queue / Background Check
                        </span>
                      )}
                    </div>
                  </div>

                  {/* STEP-BY-STEP PROGRESS TRACKER */}
                  <div className="w-full max-w-md bg-gray-50 border border-gray-200 rounded-lg p-3.5 text-left text-xs flex flex-col gap-2">
                    <div className="flex items-center gap-2 text-emerald-800 font-bold">
                      <span>✅</span>
                      <span>1. Audio recording safely stored in cloud</span>
                    </div>
                    <div className="flex items-center gap-2 text-blue-900 font-bold">
                      <span className="animate-spin inline-block">⏳</span>
                      <span>
                        2. Gemini transcribing speakers & extracting action items
                        {isActivelyRunning ? ` (${formatSeconds(jobElapsedSec)})` : '...'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-gray-400">
                      <span>○</span>
                      <span>3. Save notes & send Tasky + Slack notification</span>
                    </div>
                  </div>

                  <p className="text-[11px] max-w-md text-gray-500 leading-relaxed">
                    Long meetings (30–60+ min) typically take 30–90 seconds to analyze. You can switch to your Task Board anytime—this page auto-updates every 6 seconds and sends an alert when ready.
                  </p>

                  {selectedMeeting.audio_url && selectedIsOwner && (
                    <button
                      type="button"
                      disabled={isActivelyRunning}
                      onClick={() => handleRetryMeetingAnalysis(selectedMeeting)}
                      className={`px-4 py-2 rounded-lg text-xs font-bold border transition ${
                        isActivelyRunning
                          ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                          : 'bg-white hover:bg-gray-100 text-gray-800 border-gray-300 shadow-2xs'
                      }`}
                    >
                      {isActivelyRunning
                        ? `⏳ AI Request Running (${formatSeconds(jobElapsedSec)})...`
                        : '🔄 Re-trigger AI Analysis Now'}
                    </button>
                  )}
                </div>
              );
            })() : selectedMeeting.status === 'failed' ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 py-12">
                <span className="text-4xl">⚠️</span>
                <h3 className="font-serif font-bold text-xl text-gray-900">{selectedMeeting.title}</h3>
                <p className="text-xs max-w-md text-red-900 bg-red-50 border border-red-200 rounded-lg p-3">
                  {selectedMeeting.summary || 'Gemini could not finish analyzing this recording.'}
                </p>
                {selectedMeeting.audio_url && selectedIsOwner && (
                  <button
                    type="button"
                    onClick={() => handleRetryMeetingAnalysis(selectedMeeting)}
                    className="bg-[#333333] hover:bg-black text-white px-5 py-2.5 rounded-lg text-xs font-bold shadow-sm transition"
                  >
                    🔄 Retry AI Analysis (Audio Saved)
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-3 border-b border-gray-200 pb-3">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-xl font-serif font-bold text-gray-900">{selectedMeeting.title}</h2>
                        {selectedIsOwner ? (
                          <span className="text-[10px] font-bold bg-gray-100 text-gray-600 border border-gray-200 px-2 py-0.5 rounded">
                            {sharedWithIds.length > 0
                              ? `👥 Shared (${sharedWithIds.length})`
                              : '🔒 Private to You'}
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200 px-2 py-0.5 rounded">
                            🤝 Shared by {selectedMeeting.created_by}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-gray-500">
                        Recorded by <strong>{selectedMeeting.created_by}</strong>
                        {selectedMeeting.created_at
                          ? ` on ${new Date(selectedMeeting.created_at).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`
                          : ''}
                        {selectedMeeting.duration_seconds > 0 ? ` • Duration: ${formatSeconds(selectedMeeting.duration_seconds)}` : ''}
                        <span className="text-gray-400">
                          {selectedMeetingModel ? ` • AI: ${selectedMeetingModel}` : ' • AI: Legacy (pre-2.0)'}
                        </span>
                      </span>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap shrink-0">
                      {selectedIsOwner && selectedMeeting.transcript && (
                        <button
                          type="button"
                          disabled={isReanalyzingId === selectedMeeting.id}
                          onClick={() => handleReanalyzeTranscript(selectedMeeting)}
                          title="Re-run summary & action item extraction from the saved transcript using your highest-tier model"
                          className="px-2.5 py-1.5 text-[11px] font-bold rounded-lg border border-blue-300 bg-blue-50 hover:bg-blue-100 text-blue-950 transition disabled:opacity-50"
                        >
                          {isReanalyzingId === selectedMeeting.id ? '⏳ Re-Analyzing...' : '🔄 Re-Analyze'}
                        </button>
                      )}

                      <div className="flex bg-gray-100 p-1 rounded-lg border border-gray-200">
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
                  </div>

                  {/* OWNER-ONLY SHARING CONTROLS */}
                  {selectedIsOwner && (
                    <div className="bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-bold text-gray-600">🤝 Share Note:</span>
                        {sharedWithIds.length === 0 ? (
                          <span className="text-[11px] text-gray-400 italic">Only you can see this note</span>
                        ) : (
                          sharedWithIds.map(uid => {
                            const memberObj = teamMembers.find(m => String(m.id) === String(uid));
                            const displayName = memberObj?.name || 'Team Member';
                            return (
                              <span
                                key={uid}
                                className="inline-flex items-center gap-1 bg-purple-100 text-purple-900 border border-purple-200 px-2 py-0.5 rounded-full text-[11px] font-bold"
                              >
                                <span>{displayName}</span>
                                <button
                                  type="button"
                                  disabled={isUpdatingShare}
                                  onClick={() => handleUnshareMeeting(uid)}
                                  className="hover:text-red-700 font-bold ml-0.5"
                                  title={`Revoke access for ${displayName}`}
                                >
                                  ✕
                                </button>
                              </span>
                            );
                          })
                        )}
                      </div>

                      {availableToShare.length > 0 && (
                        <div className="flex items-center gap-1.5">
                          <select
                            value={shareTargetId}
                            onChange={(e) => setShareTargetId(e.target.value)}
                            disabled={isUpdatingShare}
                            className="p-1 text-xs border border-gray-300 rounded bg-white font-semibold"
                          >
                            <option value="">Share with employee...</option>
                            {availableToShare.map(m => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!shareTargetId || isUpdatingShare}
                            onClick={handleShareMeeting}
                            className="bg-[#333333] hover:bg-black text-white px-2.5 py-1 rounded text-[11px] font-bold disabled:opacity-40 transition"
                          >
                            Share
                          </button>
                        </div>
                      )}
                    </div>
                  )}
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
                            Set a time to schedule a 1-hour appointment on the calendar, or leave blank for All-Day.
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

                              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 sm:ml-6 items-start">
                                <div className="flex flex-col gap-1">
                                  {(item.assignees || []).length > 0 && (
                                    <div className="flex flex-wrap gap-1">
                                      {item.assignees.map(name => (
                                        <span
                                          key={name}
                                          className="inline-flex items-center gap-1 bg-emerald-50 text-emerald-900 border border-emerald-300 px-1.5 py-0.5 rounded-full text-[10px] font-bold"
                                        >
                                          <span>{name}</span>
                                          {!item.created && (
                                            <button
                                              type="button"
                                              onClick={() => handleRemoveItemAssignee(item.id, name)}
                                              className="hover:text-red-700 font-bold"
                                              title={`Remove ${name}`}
                                            >
                                              ✕
                                            </button>
                                          )}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                  <select
                                    disabled={item.created}
                                    value=""
                                    onChange={(e) => handleAddItemAssignee(item.id, e.target.value)}
                                    className="p-1.5 border border-gray-300 rounded bg-white text-xs font-semibold disabled:opacity-60"
                                  >
                                    <option value="">
                                      {(item.assignees || []).length === 0 ? 'Unassigned (+ Add person)' : '+ Add another person...'}
                                    </option>
                                    {teamMembers
                                      .filter(m => !(item.assignees || []).includes(m.name))
                                      .map(m => (
                                        <option key={m.id} value={m.name}>{m.name}</option>
                                      ))}
                                  </select>
                                </div>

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

                                <div className="flex items-center gap-1">
                                  <input
                                    type="time"
                                    disabled={item.created}
                                    value={item.time || ''}
                                    onChange={(e) => handleUpdateEditableItem(item.id, 'time', e.target.value)}
                                    title="Start time (schedules a 1-hour appointment; leave blank for All-Day)"
                                    className="w-full p-1.5 border border-gray-300 rounded bg-white text-xs font-semibold disabled:opacity-60"
                                  />
                                  {!item.created && item.time && (
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateEditableItem(item.id, 'time', '')}
                                      className="text-[10px] text-gray-400 hover:text-gray-700 font-bold px-1"
                                      title="Clear time (set All-Day)"
                                    >
                                      ✕
                                    </button>
                                  )}
                                </div>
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
