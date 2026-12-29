// src/App.tsx
// @ts-nocheck
import { useState, useEffect, useRef, useMemo } from 'react';
import { supabase } from './supabaseClient';
import Auth from './Auth';
import {
  API_BASE_URL,
  daysOfWeek,
  minuteSubSlots,
  compressImage,
  extractTaskProofUrls,
  deleteStorageUrls,
  syncPushSubscriptionSilently,
  sendNativePush,
  formatDateKey,
  addDaysToDateStr,
  getWeekStart,
  isTaskScheduledOnDay,
  getMissedDate,
  isTaskPastDue,
  isTaskDueToday,
  isTaskActiveOnDay,
  isTaskCompletedOnDay,
  shouldPulseNewTask,
  mapToDb,
  mapFromDb,
  timeToDecimal,
  decimalToTimeString,
  formatTimeLabel
} from './utils';
import CompletionModal from './components/CompletionModal';
import RescheduleModal from './components/RescheduleModal';
import SettingsModal from './components/SettingsModal';
import TaskInspectorModal from './components/TaskInspectorModal';
import TaskBuilder from './components/TaskBuilder';
import DayView from './components/DayView';
import WeekView from './components/WeekView';
import MonthView from './components/MonthView';
import Header from './components/Header';
import FilterBar from './components/FilterBar';
import DashboardTrays from './components/DashboardTrays';
import ListAndCompletedViews from './components/ListAndCompletedViews';
import InventoryDashboard from './components/InventoryDashboard';
import SupplyRequestModal from './components/SupplyRequestModal';
import ToolsHub from './components/ToolsHub';
import TurnoverView from './components/TurnoverView';
import TrashBinModal from './components/TrashBinModal';
import MergeTasksModal from './components/MergeTasksModal';

const generateTaskId = () =>
  `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [isAuthChecking, setIsAuthChecking] = useState(true);

  useEffect(() => {
    let mounted = true;

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (mounted) {
        setSession(session);
        setIsAuthChecking(false);
      }
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (mounted) {
        setSession(session);
        setIsAuthChecking(false);
      }
    });

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        supabase.auth.startAutoRefresh();
      } else {
        supabase.auth.stopAutoRefresh();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);

    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }

    return () => {
      mounted = false;
      subscription.unsubscribe();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const [currentView, setCurrentView] = useState('list');
  const [previousView, setPreviousView] = useState('list');
  const [userRole, setUserRole] = useState('employee');
  const [currentProfile, setCurrentProfile] = useState<any>(null);
  const [teamMembers, setTeamMembers] = useState([]);
  const [activeEmployeeFilters, setActiveEmployeeFilters] = useState([]);
  const [listScope, setListScope] = useState('day');
  const [isSupplyModalOpen, setIsSupplyModalOpen] = useState(false);
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [isMergeOpen, setIsMergeOpen] = useState(false);
  const [allInventory, setAllInventory] = useState([]);

  useEffect(() => {
    setListScope(userRole === 'admin' ? 'week' : 'day');
  }, [userRole]);

  const [hiddenCompanies, setHiddenCompanies] = useState(() => JSON.parse(localStorage.getItem('hiddenCompanies') || '[]'));
  const [hiddenMembers, setHiddenMembers] = useState(() => JSON.parse(localStorage.getItem('hiddenMembers') || '[]'));
  const [hideInventoryBtn, setHideInventoryBtn] = useState(() => JSON.parse(localStorage.getItem('hideInventoryBtn') || 'false'));
  const [hideSupplyBtn, setHideSupplyBtn] = useState(() => JSON.parse(localStorage.getItem('hideSupplyBtn') || 'false'));
  const [hideToolsBtn, setHideToolsBtn] = useState(() => JSON.parse(localStorage.getItem('hideToolsBtn') || 'false'));
  const [hidePropertyTasksOnBoard, setHidePropertyTasksOnBoard] = useState(() =>
    JSON.parse(localStorage.getItem('hidePropertyTasksOnBoard') || 'false')
  );

  useEffect(() => {
    localStorage.setItem('hideToolsBtn', JSON.stringify(hideToolsBtn));
  }, [hideToolsBtn]);

  useEffect(() => {
    localStorage.setItem('hidePropertyTasksOnBoard', JSON.stringify(hidePropertyTasksOnBoard));
  }, [hidePropertyTasksOnBoard]);

  useEffect(() => {
    localStorage.setItem('hiddenCompanies', JSON.stringify(hiddenCompanies));
  }, [hiddenCompanies]);

  useEffect(() => {
    localStorage.setItem('hiddenMembers', JSON.stringify(hiddenMembers));
  }, [hiddenMembers]);

  useEffect(() => {
    localStorage.setItem('hideInventoryBtn', JSON.stringify(hideInventoryBtn));
  }, [hideInventoryBtn]);

  useEffect(() => {
    localStorage.setItem('hideSupplyBtn', JSON.stringify(hideSupplyBtn));
  }, [hideSupplyBtn]);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(console.error);
    }
  }, []);

  const [companies, setCompanies] = useState([]);
  const [companiesData, setCompaniesData] = useState([]);
  const [activeCompanyFilters, setActiveCompanyFilters] = useState([]);
  const [globalPendingRequests, setGlobalPendingRequests] = useState([]);

  useEffect(() => {
    async function loadData() {
      const { data: companyData, error: compErr } = await supabase.from('companies').select('*');
      if (companyData && !compErr) {
        const compNames = companyData.map(c => c.name);
        setCompanies(compNames);
        setCompaniesData(companyData);
        if (activeCompanyFilters.length === 0) setActiveCompanyFilters(compNames);
      }

      const { data: allProfiles, error: teamErr } = await supabase.from('profiles').select('*');
      if (allProfiles && !teamErr) {
        const mappedMembers = allProfiles.map(p => ({
          id: p.id,
          name: p.name || p.email.split('@')[0],
          initials: p.initials || p.email.substring(0, 2).toUpperCase(),
          email: p.email,
          role: p.role || 'employee',
          color: p.color || '#2A9D8F',
          slackUserId: p.slack_user_id || '',
          inventoryAccess: Boolean(p.inventory_access),
          supplySheetAccess: Boolean(p.supply_sheet_access),
          supplySheetCompanies: p.supply_sheet_companies || [],
          allowInProgress: Boolean(p.allow_in_progress),
          canCreateTasks: Boolean(p.can_create_tasks),
          turnoverViewAccess: Boolean(p.turnover_view_access),
          meetingNotesAccess: Boolean(p.meeting_notes_access),
          receiptScannerAccess: Boolean(p.receipt_scanner_access)
        }));
        setTeamMembers(mappedMembers);
        if (activeEmployeeFilters.length === 0) setActiveEmployeeFilters(mappedMembers.map(m => m.name));
      }

      if (session?.user?.id) {
        const { data: myProfile, error: profileErr } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', session.user.id)
          .single();

        if (myProfile && !profileErr) {
          setUserRole(myProfile.role || 'employee');
          setCurrentProfile({
            id: myProfile.id,
            name: myProfile.name || myProfile.email.split('@')[0],
            initials: myProfile.initials || myProfile.email.substring(0, 2).toUpperCase(),
            email: myProfile.email,
            role: myProfile.role || 'employee',
            color: myProfile.color || '#2A9D8F',
            slackUserId: myProfile.slack_user_id || '',
            inventoryAccess: Boolean(myProfile.inventory_access),
            supplySheetAccess: Boolean(myProfile.supply_sheet_access),
            supplySheetCompanies: myProfile.supply_sheet_companies || [],
            allowInProgress: Boolean(myProfile.allow_in_progress),
            canCreateTasks: Boolean(myProfile.can_create_tasks),
            turnoverViewAccess: Boolean(myProfile.turnover_view_access),
            meetingNotesAccess: Boolean(myProfile.meeting_notes_access),
            receiptScannerAccess: Boolean(myProfile.receipt_scanner_access)
          });
        }
      }

      const { data: invData } = await supabase.from('inventory').select('*').order('name');
      if (invData) setAllInventory(invData);
    }

    if (session) loadData();
  }, [session]);

  const currentUserName = currentProfile?.name || session?.user?.email?.split('@')[0] || '';

  useEffect(() => {
    if (!session || !currentUserName) return;

    syncPushSubscriptionSilently(currentUserName);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncPushSubscriptionSilently(currentUserName);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [session, currentUserName]);

  const fetchGlobalRequests = async () => {
    if (!session || companiesData.length === 0) return;

    const managedComps = companiesData
      .filter(c => c.inventory_manager === currentUserName)
      .map(c => c.name);
    
    if (managedComps.length === 0) {
      setGlobalPendingRequests([]);
      return;
    }

    const { data, error } = await supabase
      .from('supply_requests')
      .select('*')
      .in('company', managedComps)
      .eq('status', 'pending');
      
    if (!error && data) {
      setGlobalPendingRequests(data);
    }
  };

  useEffect(() => {
    fetchGlobalRequests();

    const reqChannel = supabase
      .channel('global-supply-requests')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'supply_requests' }, () => {
        fetchGlobalRequests();
      })
      .subscribe();

    return () => { supabase.removeChannel(reqChannel); };
  }, [session, companiesData, currentUserName, currentView]);

  const handleLogout = async () => {
    await supabase.auth.signOut();
  };

  const [currentDate, setCurrentDate] = useState(new Date());
  
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const searchRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (searchRef.current && !searchRef.current.contains(e.target)) {
        setIsSearchFocused(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);

  useEffect(() => {
    if (!currentUserName) return;

    const fetchNotifs = async () => {
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .or(`and(target_type.eq.role,target_value.eq."${userRole}"),and(target_type.eq.userName,target_value.eq."${currentUserName}")`)
        .order('created_at', { ascending: false })
        .limit(50);
        
      if (error) {
        console.error("Error fetching notifications:", error);
      } else if (data) {
        const mapped = data.map(n => ({
          id: n.id,
          text: n.text,
          type: n.type,
          targetType: n.target_type,
          targetValue: n.target_value,
          taskId: n.task_id,
          taskDate: n.task_date,
          read: n.read,
          time: new Date(n.created_at).toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' @ ' + new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }));
        setNotifications(mapped);
      }
    };

    fetchNotifs();

    const channel = supabase.channel('db-notifications')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, () => {
         fetchNotifs();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [userRole, currentUserName]);

  const dispatchNotification = async (targetType, targetValue, type, bellText, pushTitle, pushMessage, taskId = null, taskDate = null) => {
    if (pushTitle && pushMessage) {
      sendNativePush({ targetType, targetValue, title: pushTitle, message: pushMessage });
    }

    if (bellText) {
      const { error } = await supabase.from('notifications').insert({
        text: bellText,
        type: type,
        target_type: targetType,
        target_value: targetValue,
        task_id: taskId,
        task_date: taskDate,
        read: false
      });
      if (error) {
        console.error("Error saving notification to DB:", error);
      } else {
        const { data: overflow } = await supabase
          .from('notifications')
          .select('id')
          .eq('target_type', targetType)
          .eq('target_value', targetValue)
          .order('created_at', { ascending: false })
          .range(50, 200);

        if (overflow && overflow.length > 0) {
          await supabase
            .from('notifications')
            .delete()
            .in('id', overflow.map(n => n.id));
        }
      }
    }
  };

  const handleNotificationClick = async (notif) => {
    setNotifications(prev => prev.map(n => n.id === notif.id ? { ...n, read: true } : n));
    await supabase.from('notifications').update({ read: true }).eq('id', notif.id);
    
    if (['supply_request', 'inventory_low', 'supply_approved', 'supply_rejected'].includes(notif.type)) {
      setCurrentView('inventory');
      setIsNotifOpen(false);
      return;
    }

    if (notif.taskId) {
      let targetTask = tasks.find(t => t.id === notif.taskId);
      if (!targetTask) {
        const { data } = await supabase.from('tasks').select('*').eq('id', notif.taskId).single();
        if (data) {
          targetTask = mapRawTask(data);
          setTasks(prev => [targetTask, ...prev]);
        }
      }
      if (targetTask) {
        handleOpenModal(targetTask, notif.taskDate || targetTask.date);
        setIsNotifOpen(false);
      } else {
        alert("This task could not be found or may have been deleted.");
      }
    } else {
       setIsNotifOpen(false);
    }
  };

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [editingMemberId, setEditingMemberId] = useState(null);
  const [newCompanyInput, setNewCompanyInput] = useState('');
  const [editingCompany, setEditingCompany] = useState<string | null>(null);
  const [editingCompanyInput, setEditingCompanyInput] = useState('');
  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberPassword, setMemberPassword] = useState('');
  const [memberSlackId, setMemberSlackId] = useState('');
  const [memberRole, setMemberRole] = useState('employee');
  const [memberColor, setMemberColor] = useState('#2A9D8F');
  const [showPassword, setShowPassword] = useState(false);

  const [selectedTask, setSelectedTask] = useState(null);
  const [selectedInstanceDate, setSelectedInstanceDate] = useState('');
  const [isEditing, setIsEditing] = useState(false);

  const [taskTitle, setTaskTitle] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskCompany, setTaskCompany] = useState(''); 
  const [selectedAssignees, setSelectedAssignees] = useState([]);
  const [taskPriority, setTaskPriority] = useState('Standard'); 
  const [taskDate, setTaskDate] = useState('');
  const [hasSpecificTime, setHasSpecificTime] = useState(false); 
  const [startTime, setStartTime] = useState('13:00');
  const [endTime, setEndTime] = useState('14:00');
  const [isLongTerm, setIsLongTerm] = useState(false);

  const [recurrenceType, setRecurrenceType] = useState('once');
  const [activeDays, setActiveDays] = useState([]);
  const [cadenceDays, setCadenceDays] = useState(14);

  const [chainedSteps, setChainedSteps] = useState([]);
  const [requiresPhoto, setRequiresPhoto] = useState(false);
  const [requiresComment, setRequiresComment] = useState(false);
  const [allowAssigneeDeadlineChange, setAllowAssigneeDeadlineChange] = useState(true);

  const [requireChecklist, setRequireChecklist] = useState(false);
  const [checklist, setChecklist] = useState([]);
  const [checklistException, setChecklistException] = useState('');

  const [propertyName, setPropertyName] = useState('');
  const [unitName, setUnitName] = useState('');
  const [requireAiQc, setRequireAiQc] = useState(false);
  const [taskAttachments, setTaskAttachments] = useState([]);

  const [notifyOnComplete, setNotifyOnComplete] = useState(true); 
  const [notifyOnComment, setNotifyOnComment] = useState(true);   
  const [notifyOnDeadlineChange, setNotifyOnDeadlineChange] = useState(true); 
  const [notifyOnTaskCreated, setNotifyOnTaskCreated] = useState(true); 
  
  const [openCommentInput, setExecutionComment] = useState('');
  const [photoUploaded, setPhotoUploaded] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [additionalNote, setAdditionalNote] = useState('');

  const [draggedTaskId, setDraggedTaskId] = useState(null);
  const [draggedInstanceDate, setDraggedInstanceDate] = useState(null);
  const [hoverSlot, setHoverSlot] = useState(null);
  const [reschedulePrompt, setReschedulePrompt] = useState(null);
  const [resizingTaskId, setResizingTaskId] = useState(null);
  const resizeStateRef = useRef(null);
  const [completionPrompt, setCompletionPrompt] = useState(null);

  const [tasks, setTasks] = useState([]);
  const [isDbLoading, setIsDbLoading] = useState(true);
  const [hasLoadedFullHistory, setHasLoadedFullHistory] = useState(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);

  const activeTasks = useMemo(
    () => tasks.filter(t => !t.deletedAt),
    [tasks]
  );

  const trashedTasks = useMemo(
    () =>
      tasks.filter(t => {
        if (!t.deletedAt) return false;
        return Date.now() - new Date(t.deletedAt).getTime() < THIRTY_DAYS_MS;
      }),
    [tasks]
  );

  const getNinetyDaysAgoStr = () => {
    const d = new Date();
    d.setDate(d.getDate() - 90);
    return formatDateKey(d);
  };

  let gridStartHour = 6;
  let gridEndHour = 20;

  const isCurrentInstanceCompleted = selectedTask && (
    selectedTask.status === 'completed' || 
    (selectedTask.completedDates && selectedTask.completedDates.includes(selectedInstanceDate))
  );

  const draggedTaskObj = draggedTaskId ? activeTasks.find(t => t.id === draggedTaskId) : null;

  const mapRawTask = (d) => {
    const mappedItem = mapFromDb(d);
    return {
      ...mappedItem,
      requireChecklist: d.require_checklist || false,
      checklist: typeof d.checklist === 'string' ? JSON.parse(d.checklist) : (d.checklist || []),
      propertyId: d.property_id || null,
      propertyName: d.property_name || '',
      unitName: d.unit_name || '',
      icalUnitId: d.ical_unit_id || null,
      workflowStageIndex: Number(d.workflow_stage_index || 0),
      workflowStages: typeof d.workflow_stages === 'string' ? JSON.parse(d.workflow_stages) : (d.workflow_stages || []),
      sameDayCheckinTime: d.same_day_checkin_time || null,
      requireAiQc: Boolean(d.require_ai_qc),
      aiQcStatus: d.ai_qc_status || 'none',
      aiQcResults: typeof d.ai_qc_results === 'string' ? JSON.parse(d.ai_qc_results) : (d.ai_qc_results || {}),
      inProgressDates: d.in_progress_dates || [],
      pausedDates: d.paused_dates || [],
      createdBy: d.created_by || '',
      createdByRole: d.created_by_role || '',
      seenBy: Array.isArray(d.seen_by) ? d.seen_by : [],
      createdAt: d.created_at || null,
      deletedAt: d.deleted_at || null,
      deletedBy: d.deleted_by || null
    };
  };

  const loadOlderTaskHistory = async () => {
    if (hasLoadedFullHistory || isLoadingHistory || !session) return;
    setIsLoadingHistory(true);
    try {
      const cutoffStr = getNinetyDaysAgoStr();
      const { data, error } = await supabase
        .from('tasks')
        .select('*')
        .lt('date', cutoffStr)
        .eq('status', 'completed')
        .order('date', { ascending: false });

      if (!error && data) {
        const mappedOld = data.map(mapRawTask);
        setTasks(prev => {
          const merged = new Map(prev.map(t => [String(t.id), t]));
          mappedOld.forEach(oldTask => merged.set(String(oldTask.id), oldTask));
          return Array.from(merged.values());
        });
        setHasLoadedFullHistory(true);
      }
    } finally {
      setIsLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (!session) return;

    const fetchCloudData = async () => {
      const cutoffStr = getNinetyDaysAgoStr();
      let { data, error } = hasLoadedFullHistory
        ? await supabase.from('tasks').select('*')
        : await supabase
            .from('tasks')
            .select('*')
            .or(`date.gte.${cutoffStr},date.is.null,status.neq.completed,deleted_at.not.is.null`);

      if (error) {
        console.warn('Filtered task fetch failed, falling back to full fetch:', error.message);
        const fallback = await supabase.from('tasks').select('*');
        data = fallback.data;
        error = fallback.error;
      }

      if (error) {
        console.error('Error fetching tasks from cloud:', error);
      } else if (data) {
        const mapped = data.map(mapRawTask);
        setTasks(mapped);
      }
      setIsDbLoading(false);
    };

    fetchCloudData();

    const channel = supabase
      .channel(`tasks-realtime-${session.user.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tasks' },
        (payload) => {
          if (payload.eventType === 'INSERT' && payload.new) {
            const mappedNew = mapRawTask(payload.new);
            setTasks(prev =>
              prev.some(t => String(t.id) === String(mappedNew.id))
                ? prev.map(t => (String(t.id) === String(mappedNew.id) ? mappedNew : t))
                : [mappedNew, ...prev]
            );
          } else if (payload.eventType === 'UPDATE' && payload.new) {
            const mappedUpdated = mapRawTask(payload.new);
            setTasks(prev =>
              prev.map(t => (String(t.id) === String(mappedUpdated.id) ? mappedUpdated : t))
            );
          } else if (payload.eventType === 'DELETE' && payload.old) {
            setTasks(prev =>
              prev.filter(t => String(t.id) !== String(payload.old.id))
            );
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session, companies, hasLoadedFullHistory]);

  useEffect(() => {
    if (!session || hasLoadedFullHistory) return;

    const cutoffStr = getNinetyDaysAgoStr();
    const viewingDateStr = formatDateKey(currentDate);

    const needsArchive =
      (searchQuery && searchQuery.trim().length > 0) ||
      (viewingDateStr && viewingDateStr < cutoffStr);

    if (needsArchive) {
      loadOlderTaskHistory();
    }
  }, [session, searchQuery, currentDate, hasLoadedFullHistory]);
  
  const masterCompanyList = [...new Set(companies)];

  const getCurrentTimestamp = () => {
    const now = new Date();
    return now.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) + ' @ ' + now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const handlePrevDate = () => {
    const d = new Date(currentDate);
    if (currentView === 'day' || ((currentView === 'list' || currentView === 'completed') && listScope === 'day')) {
      d.setDate(d.getDate() - 1);
    } else if (currentView === 'week' || ((currentView === 'list' || currentView === 'completed') && listScope === 'week')) {
      d.setDate(d.getDate() - 7);
    } else if (currentView === 'month') {
      d.setMonth(d.getMonth() - 1);
    }
    setCurrentDate(d);
  };

  const handleNextDate = () => {
    const d = new Date(currentDate);
    if (currentView === 'day' || ((currentView === 'list' || currentView === 'completed') && listScope === 'day')) {
      d.setDate(d.getDate() + 1);
    } else if (currentView === 'week' || ((currentView === 'list' || currentView === 'completed') && listScope === 'week')) {
      d.setDate(d.getDate() + 7);
    } else if (currentView === 'month') {
      d.setMonth(d.getMonth() + 1);
    }
    setCurrentDate(d);
  };

  const handleToday = () => {
    setCurrentDate(new Date());
  };

  const getHeaderTitle = () => {
    if (currentView === 'day' || ((currentView === 'list' || currentView === 'completed') && listScope === 'day')) {
      return `${daysOfWeek[currentDate.getDay()]}, ${currentDate.toLocaleDateString('en-US', { month: 'long' })} ${currentDate.getDate()}, ${currentDate.getFullYear()}`;
    }

    if (currentView === 'week' || ((currentView === 'list' || currentView === 'completed') && listScope === 'week')) {
      let start = new Date(currentDate);
      if (currentView === 'list' || currentView === 'completed') {
        const day = start.getDay();
        const diff = start.getDate() - day + (day === 0 ? -6 : 1);
        start.setDate(diff);
      } else {
        start = getWeekStart(currentDate);
      }
      const end = new Date(start);
      end.setDate(end.getDate() + 6);
      return `Week of ${start.toLocaleDateString('en-US', { month: 'short' })} ${start.getDate()} - ${end.toLocaleDateString('en-US', { month: 'short' })} ${end.getDate()}, ${end.getFullYear()}`;
    }

    if (currentView === 'month') {
      return `${currentDate.toLocaleDateString('en-US', { month: 'long' })} ${currentDate.getFullYear()}`;
    }

    return 'Command Center';
  };

  const handleOpenCreateView = () => {
    setPreviousView(currentView);
    resetForm();
    setCurrentView('create');
  };

  const computeDynamicLayouts = (colTasks) => {
    if (!colTasks || colTasks.length === 0) return {};

    const items = colTasks.map(t => {
      const isFlex = (t.type === 'flexible' || t.startHour === null || t.startHour === undefined);
      const start = isFlex ? gridStartHour : Number(t.startHour || gridStartHour);
      const dur = isFlex ? (gridEndHour - gridStartHour + 1) : Number(t.duration || 1.0);
      return { id: t.id, start, end: start + dur, isFlex, task: t };
    });

    items.sort((a, b) => {
      if (a.isFlex !== b.isFlex) return a.isFlex ? -1 : 1;
      if (a.start !== b.start) return a.start - b.start;
      return (b.end - b.start) - (a.end - a.start);
    });

    const clusters = [];
    items.forEach(item => {
      let targetCluster = null;
      for (let cluster of clusters) {
        if (cluster.some(c => Math.max(item.start, c.start) < Math.min(item.end, c.end))) {
          targetCluster = cluster;
          break;
        }
      }
      if (targetCluster) {
        targetCluster.push(item);
      } else {
        clusters.push([item]);
      }
    });

    const layouts = {};
    clusters.forEach(cluster => {
      const cols = [];
      cluster.forEach(item => {
        let placed = false;
        for (let col of cols) {
          if (col[col.length - 1].end <= item.start) {
            col.push(item);
            placed = true;
            break;
          }
        }
        if (!placed) {
          cols.push([item]);
        }
      });

      const numCols = cols.length;
      cols.forEach((col, colIdx) => {
        col.forEach(item => {
          const leftPct = (colIdx / numCols) * 100;
          const widthPct = (1.0 / numCols) * 100;
          layouts[item.id] = {
            left: `${leftPct}%`,
            width: `calc(${widthPct}% - 12px)`,
            startPx: (item.start - gridStartHour) * 80,
            heightPx: Math.max(28, (item.end - item.start) * 80 - 2),
            numCols,
            colIdx,
            isFlex: item.isFlex
          };
        });
      });
    });

    return layouts;
  };

  const handleResizeStart = (e, task, edge) => {
    e.stopPropagation();
    e.preventDefault(); 
    if (userRole !== 'admin') return;

    resizeStateRef.current = {
      id: task.id,
      edge,
      initialStartHour: task.startHour,
      initialDuration: task.duration,
      initialMouseY: e.clientY
    };
    setResizingTaskId(task.id);
  };

  useEffect(() => {
    const handleMove = (e) => {
      if (!resizeStateRef.current) return;
      const state = resizeStateRef.current;
      
      const deltaY = e.clientY - state.initialMouseY;
      const deltaHours = Math.round(deltaY / 20) * 0.25;

      let newStartHour = state.initialStartHour;
      let newDuration = state.initialDuration;

      if (state.edge === 'top') {
        newStartHour = state.initialStartHour + deltaHours;
        newDuration = state.initialDuration - deltaHours;
        if (newDuration < 0.5) {
          newDuration = 0.5;
          newStartHour = state.initialStartHour + state.initialDuration - 0.5;
        }
        if (newStartHour < 0) {
          newStartHour = 0;
          newDuration = state.initialStartHour + state.initialDuration;
        }
      } else {
        newDuration = state.initialDuration + deltaHours;
        if (newDuration < 0.5) newDuration = 0.5;
        if (state.initialStartHour + newDuration > 24) {
          newDuration = 24 - state.initialStartHour;
        }
      }

      setTasks(prevTasks => prevTasks.map(t => {
        if (t.id === state.id) {
          const sStr = decimalToTimeString(newStartHour);
          const eStr = decimalToTimeString(newStartHour + newDuration);
          return {
            ...t,
            startHour: newStartHour,
            duration: newDuration,
            startTime: sStr,
            endTime: eStr,
            timeLabel: formatTimeLabel(sStr, eStr)
          };
        }
        return t;
      }));
    };

    const handleUp = async () => {
      if (resizeStateRef.current) {
        const state = resizeStateRef.current;
        const resizedTask = tasks.find(t => t.id === state.id);
        if (resizedTask) {
          await supabase.from('tasks').update(mapToDb(resizedTask)).eq('id', resizedTask.id);

          (resizedTask.assignees || []).forEach(assigneeName => {
            dispatchNotification(
              'userName',
              assigneeName,
              'resize',
              `⏱️ Schedule Modified: Duration changed for "${resizedTask.title}"`,
              '⏱️ Schedule Modified',
              `Task duration modified for "${resizedTask.title}"`,
              resizedTask.id,
              resizedTask.date
            );
          });
        }
        resizeStateRef.current = null;
        setResizingTaskId(null);
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [tasks]);

  const handleDragStart = (e, taskId, sourceDate = null) => {
    if (userRole !== 'admin') return;
    setDraggedTaskId(taskId);
    setDraggedInstanceDate(sourceDate);
    
    const payload = JSON.stringify({ taskId, sourceDate });
    e.dataTransfer.setData('text/plain', payload);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e) => {
    if (userRole !== 'admin') return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleDragEnd = () => {
    setDraggedTaskId(null);
    setDraggedInstanceDate(null);
    setHoverSlot(null);
  };

  const handleSubSlotDragOver = (e, dateStr, targetHour, memberName) => {
    if (userRole !== 'admin' || !draggedTaskId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';

    setHoverSlot(prev => {
      if (prev && prev.dateStr === dateStr && prev.targetHour === targetHour && prev.memberName === memberName) return prev;
      return { dateStr, targetHour, memberName };
    });
  };

  const applyTaskMove = async (taskId, targetDate, targetHour, targetMemberName, updateSeries = false, sourceDateFromPrompt = null, isAllDayDrop = false) => {
    const todayStr = formatDateKey(new Date());
    let dbPayloads = [];
    
    const moveNote = `📅 Rescheduled to ${targetDate} by ${currentUserName} [${getCurrentTimestamp()}]`;
    const taskToMove = activeTasks.find(t => t.id === taskId);
    if (taskToMove) {
      const notifyUsers = targetMemberName ? [targetMemberName] : (taskToMove.assignees || []);
      notifyUsers.forEach(assigneeName => {
        dispatchNotification(
          'userName',
          assigneeName,
          'schedule',
          `📅 Rescheduled: "${taskToMove.title}" moved to ${targetDate}`,
          '📅 Schedule Updated',
          `"${taskToMove.title}" has been moved to ${targetDate}`,
          taskToMove.id,
          targetDate
        );
      });
    }

    setTasks(prevTasks => {
      const targetTask = prevTasks.find(t => t.id === taskId);
      if (!targetTask) return prevTasks;

      let isFlex = targetTask.type === 'flexible';
      if (isAllDayDrop) {
        isFlex = true;
      } else if (targetHour !== null) {
        isFlex = false;
      }
      
      let startDec = isFlex ? null : (targetHour !== null ? targetHour : (targetTask.startHour !== null ? targetTask.startHour : 9));
      let dur = isFlex ? null : (targetTask.type === 'flexible' ? 1 : (targetTask.duration || 1));
      let sStr = isFlex ? null : decimalToTimeString(startDec);
      let eStr = isFlex ? null : decimalToTimeString(startDec + dur);
      let label = isFlex ? 'All-Day' : formatTimeLabel(sStr, eStr);

      const effectiveSourceDate = sourceDateFromPrompt || targetTask.date;

      if (targetTask.recurrenceType !== 'once' && !updateSeries) {
        const currentRescheduled = { ...(targetTask.rescheduledDates || {}) };
        const existingEntry = Object.entries(currentRescheduled).find(([, movedTo]) => movedTo === effectiveSourceDate);
        const canonicalOrigDate = existingEntry ? existingEntry[0] : effectiveSourceDate;

        if (canonicalOrigDate) {
          if (targetDate === canonicalOrigDate) {
            delete currentRescheduled[canonicalOrigDate];
          } else {
            currentRescheduled[canonicalOrigDate] = targetDate;
          }
        }

        const cleanedExceptions = (targetTask.exceptionDates || []).filter(d => d !== canonicalOrigDate);
        const singleMoveNote = `📅 Single occurrence (${canonicalOrigDate || effectiveSourceDate}) moved to ${targetDate} by ${currentUserName} [${getCurrentTimestamp()}]`;

        const updatedMaster = {
          ...targetTask,
          assignees: targetMemberName ? [targetMemberName] : (targetTask.assignees || []),
          startHour: startDec,
          duration: dur,
          startTime: sStr,
          endTime: eStr,
          timeLabel: label,
          type: isFlex ? 'flexible' : 'timed',
          exceptionDates: cleanedExceptions,
          rescheduledDates: currentRescheduled,
          comments: [...(targetTask.comments || []), singleMoveNote]
        };

        dbPayloads.push({ action: 'update', payload: updatedMaster });
        return prevTasks.map(t => (t.id === taskId ? updatedMaster : t));
      }

      if (targetTask.recurrenceType !== 'once' && updateSeries) {
        const parts = targetDate.split('-');
        const targetD = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        const targetDayName = !isNaN(targetD.getTime()) ? daysOfWeek[targetD.getDay()] : (targetTask.activeDays?.[0] || 'Mon');
        const seriesMoveNote = `🔄 Recurring series schedule updated to ${targetDate} (${targetDayName}) by ${currentUserName} [${getCurrentTimestamp()}]`;

        const updatedSeriesTask = {
          ...targetTask,
          date: targetDate,
          activeDays: [targetDayName],
          assignees: targetMemberName ? [targetMemberName] : (targetTask.assignees || []),
          startHour: startDec,
          duration: dur,
          startTime: sStr,
          endTime: eStr,
          timeLabel: label,
          type: isFlex ? 'flexible' : 'timed',
          exceptionDates: [],
          rescheduledDates: {},
          endDate: null,
          comments: [...(targetTask.comments || []), seriesMoveNote]
        };

        dbPayloads.push({ action: 'update', payload: updatedSeriesTask });
        return prevTasks.map(t => (t.id === taskId ? updatedSeriesTask : t));
      }

      return prevTasks.map(t => {
        if (t.id === taskId) {
          const newIsOverdue = Boolean(targetDate && targetDate.trim() !== '' && targetDate < todayStr && t.status !== 'completed');
          const updatedStandard = {
            ...t,
            date: targetDate,
            assignees: targetMemberName ? [targetMemberName] : (t.assignees || []),
            startHour: startDec,
            duration: dur,
            startTime: sStr,
            endTime: eStr,
            timeLabel: label,
            type: isFlex ? 'flexible' : 'timed',
            isOverdue: newIsOverdue,
            overdueNotified: newIsOverdue,
            comments: [...(t.comments || []), moveNote] 
          };
          dbPayloads.push({ action: 'update', payload: updatedStandard });
          return updatedStandard;
        }
        return t;
      });
    });

    for (const job of dbPayloads) {
      const dbData = {
        ...mapToDb(job.payload),
        require_checklist: job.payload.requireChecklist,
        checklist: job.payload.checklist,
        property_name: job.payload.propertyName || '',
        unit_name: job.payload.unitName || '',
        require_ai_qc: Boolean(job.payload.requireAiQc),
        ai_qc_status: job.payload.aiQcStatus || 'none'
      };
      if (job.action === 'update') {
        const { error } = await supabase.from('tasks').update(dbData).eq('id', job.payload.id);
        if (error) {
          console.error('Supabase Move Update Error:', error);
          alert(`Could not save reschedule to database: ${error.message}`);
        }
      }
      if (job.action === 'insert') {
        const { error } = await supabase.from('tasks').insert(dbData);
        if (error) {
          console.error('Supabase Move Insert Error:', error);
          alert(`Could not save task to database: ${error.message}`);
        }
      }
    }

    setReschedulePrompt(null);
    setDraggedTaskId(null);
    setDraggedInstanceDate(null);
    setHoverSlot(null);
  };

  const handleDropSlot = (e, targetDate, targetHour = null, targetMemberName = null, isAllDayDrop = false) => {
    if (userRole !== 'admin') return;
    e.preventDefault();
    
    let taskId, sourceDate;
    const data = e.dataTransfer.getData('text/plain');
    if (data) {
      try {
        const payload = JSON.parse(data);
        taskId = payload.taskId;
        sourceDate = payload.sourceDate;
      } catch (err) {
        taskId = data;
      }
    }
    
    if (!taskId) taskId = draggedTaskId;
    if (!sourceDate) sourceDate = draggedInstanceDate;

    const task = activeTasks.find(t => t.id === taskId);
    setHoverSlot(null);

    if (!task) return;

    if (task.recurrenceType !== 'once') {
      setReschedulePrompt({ 
        task, 
        targetDate, 
        targetHour, 
        targetMemberName,
        sourceDate: sourceDate || targetDate,
        isAllDayDrop
      });
    } else {
      applyTaskMove(taskId, targetDate, targetHour, targetMemberName, false, sourceDate, isAllDayDrop);
    }
  };

  const resetMemberForm = () => {
    setMemberName('');
    setMemberEmail('');
    setMemberPassword('');
    setMemberSlackId('');
    setMemberRole('employee');
    setMemberColor('#2A9D8F');
    setEditingMemberId(null);
    setShowPassword(false);
  };

  const handleOpenEditMember = (member) => {
    setEditingMemberId(member.id);
    setMemberName(member.name);
    setMemberEmail(member.email);
    setMemberPassword(member.password || '');
    setMemberSlackId(member.slackUserId || '');
    setMemberRole(member.role);
    setMemberColor(member.color || '#2A9D8F');
  };

  const handleDeleteMember = async (id, name) => {
    if (teamMembers.length <= 1) return alert('At least one team member must remain.');
    await supabase.from('profiles').delete().eq('id', id);
    setTeamMembers(teamMembers.filter(m => m.id !== id));
    setActiveEmployeeFilters(activeEmployeeFilters.filter(n => n !== name));
    resetMemberForm();
  };

  const handleRenameCompany = async (oldName: string, newName: string) => {
    if (!newName.trim() || oldName === newName) {
      setEditingCompany(null);
      return;
    }

    const trimmed = newName.trim();

    setCompanies(prev => prev.map(c => c === oldName ? trimmed : c));
    setCompaniesData(prev => prev.map(c => c.name === oldName ? { ...c, name: trimmed } : c));
    setActiveCompanyFilters(prev => prev.map(c => c === oldName ? trimmed : c));
    setTasks(prev => prev.map(t => t.company === oldName ? { ...t, company: trimmed } : t));

    await supabase.from('companies').update({ name: trimmed }).eq('name', oldName);
    await supabase.from('tasks').update({ company: trimmed }).eq('company', oldName);

    setEditingCompany(null);
    setEditingCompanyInput('');
  };

  const handleDeleteCompany = async (nameToDelete: string) => {
    if (companies.length <= 1) {
      return alert('You must have at least one company in the system.');
    }

    const tasksUsingCompany = activeTasks.filter(t => t.company === nameToDelete);
    let deleteTasksToo = false;

    if (tasksUsingCompany.length > 0) {
      const confirmDelete = window.confirm(
        `There are ${tasksUsingCompany.length} task(s) associated with "${nameToDelete}".\n\nClick OK to remove "${nameToDelete}" AND delete those ${tasksUsingCompany.length} demo/leftover tasks.\nClick Cancel to keep the company.`
      );
      if (!confirmDelete) return;
      deleteTasksToo = true;
    }

    setCompanies(prev => prev.filter(c => c !== nameToDelete));
    setCompaniesData(prev => prev.filter(c => c.name !== nameToDelete));
    setActiveCompanyFilters(prev => prev.filter(c => c !== nameToDelete));

    if (deleteTasksToo) {
      const allCompanyTasks = tasks.filter(t => t.company === nameToDelete);
      const orphanUrls = allCompanyTasks.flatMap(t => extractTaskProofUrls(t.comments));
      if (orphanUrls.length > 0) await deleteStorageUrls(orphanUrls);
      setTasks(prev => prev.filter(t => t.company !== nameToDelete));
      await supabase.from('tasks').delete().eq('company', nameToDelete);
    }

    const { error } = await supabase.from('companies').delete().eq('name', nameToDelete);
    if (error) alert(`Database Error: ${error.message}`);
  };

  const handleAddCompany = async () => {
    const newName = newCompanyInput.trim();
    if (!newName || companies.includes(newName)) return;

    const newId = crypto.randomUUID();
    const newCompObj = { id: newId, name: newName, inventory_enabled: false };

    setCompanies(prev => [...prev, newName]);
    setCompaniesData(prev => [...prev, newCompObj]);
    setActiveCompanyFilters(prev => [...prev, newName]);
    setNewCompanyInput('');

    const { error } = await supabase.from('companies').insert(newCompObj);
    
    if (error) {
      alert(`Database Error: ${error.message}`);
      setCompanies(prev => prev.filter(c => c !== newName));
      setCompaniesData(prev => prev.filter(c => c.name !== newName));
      setActiveCompanyFilters(prev => prev.filter(c => c !== newName));
    }
  };

  const resetForm = () => {
    setTaskTitle('');
    setTaskDesc('');
    setTaskCompany(''); 
    setSelectedAssignees([]);
    setTaskPriority('Standard'); 
    setTaskDate(formatDateKey(currentDate));
    setHasSpecificTime(false); 
    setStartTime('09:00');
    setEndTime('11:00');
    setIsLongTerm(false);
    setRecurrenceType('once');
    setActiveDays([]);
    setCadenceDays(7); 
    setChainedSteps([]);
    setRequiresPhoto(false);
    setRequiresComment(false);
    setAllowAssigneeDeadlineChange(true);
    setNotifyOnComplete(true); 
    setNotifyOnComment(true);   
    setNotifyOnDeadlineChange(true);
    setNotifyOnTaskCreated(true);
    
    setRequireChecklist(false);
    setChecklist([]);
    setChecklistException('');

    setPropertyName('');
    setUnitName('');
    setRequireAiQc(false);
    setTaskAttachments([]);
  };

  const handleAddChecklistItem = () => {
    setChecklist([...checklist, { id: crypto.randomUUID(), text: '', completedDates: [] }]);
  };

  const handleUpdateChecklistItem = (id, text) => {
    setChecklist(checklist.map(i => i.id === id ? { ...i, text } : i));
  };

  const handleRemoveChecklistItem = (id) => {
    setChecklist(checklist.filter(i => i.id !== id));
  };

  const handleToggleChecklistItem = async (taskId, itemId, instanceDate) => {
    const target = tasks.find(t => t.id === taskId);
    if (!target) return;
    
    const newChecklist = target.checklist.map(item => {
      if (item.id === itemId) {
        const dates = item.completedDates || [];
        const isDone = dates.includes(instanceDate);
        return { 
          ...item, 
          completedDates: isDone ? dates.filter(d => d !== instanceDate) : [...dates, instanceDate] 
        };
      }
      return item;
    });

    const updatedTask = { ...target, checklist: newChecklist };
    
    setTasks(tasks.map(t => t.id === taskId ? updatedTask : t));
    if (selectedTask?.id === taskId) setSelectedTask(updatedTask);
    
    await supabase.from('tasks').update({ checklist: newChecklist }).eq('id', taskId);
  };

  const handleAddChainedStep = () => {
    setChainedSteps([...chainedSteps, { title: '', desc: '', relativeDays: 1, assignee: 'Same as Parent', priority: 'Standard', requiresPhoto: false, requiresComment: false }]);
  };

  const handleUpdateChainedStep = (index, field, value) => {
    setChainedSteps(chainedSteps.map((step, i) => i === index ? { ...step, [field]: value } : step));
  };

  const handleRemoveChainedStep = (index) => {
    setChainedSteps(chainedSteps.filter((_, i) => i !== index));
  };

  const toggleEmployeeFilter = (memberName) => {
    if (activeEmployeeFilters.includes(memberName)) {
      if (activeEmployeeFilters.length === 1) return;
      setActiveEmployeeFilters(activeEmployeeFilters.filter(m => m !== memberName));
    } else {
      setActiveEmployeeFilters([...activeEmployeeFilters, memberName]);
    }
  };

  const toggleCompanyFilter = (comp) => {
    if (activeCompanyFilters.includes(comp)) {
      if (activeCompanyFilters.length === 1) return;
      setActiveCompanyFilters(activeCompanyFilters.filter(c => c !== comp));
    } else {
      setActiveCompanyFilters([...activeCompanyFilters, comp]);
    }
  };

  const toggleDay = (day) => {
    setActiveDays(prev => prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]);
  };

  const getMemberConfig = (name) => {
    const found = teamMembers.find(m => m.name === name);
    if (found) {
      return { name: found.name, initials: found.initials, color: found.color, badgeBg: found.color + '20', badgeText: found.color };
    }
    return { name: name || 'Unassigned', initials: '??', color: '#6B7280', badgeBg: '#F3F4F6', badgeText: '#374151' };
  };

  const handleAddAssignee = (name) => {
    if (name && !selectedAssignees.includes(name)) setSelectedAssignees([...selectedAssignees, name]);
  };

  const handleRemoveAssignee = (name) => {
    setSelectedAssignees(selectedAssignees.filter(a => a !== name));
  };

  const handleDeployTask = async () => {
    if (!taskTitle.trim()) return alert('Please provide a task title.');
    if (!taskCompany) return alert('Please select a company for this task.');

    const normalizedCreatorRole = String(userRole || '').toLowerCase().trim() || 'employee';
    const isAdminUser = normalizedCreatorRole === 'admin';
    const effectiveRecurrence = isAdminUser ? recurrenceType : 'once';
    const effectiveLongTerm = isAdminUser ? isLongTerm : false;
    const effectiveRequiresPhoto = isAdminUser ? requiresPhoto : false;
    const effectiveRequiresComment = isAdminUser ? requiresComment : false;
    const effectiveRequireAiQc = isAdminUser ? requireAiQc : false;
    const effectiveNotifyOnComplete = isAdminUser ? notifyOnComplete : true;
    const effectiveNotifyOnComment = isAdminUser ? notifyOnComment : true;
    const effectiveNotifyOnDeadlineChange = isAdminUser ? notifyOnDeadlineChange : true;
    const effectiveNotifyOnTaskCreated = isAdminUser ? notifyOnTaskCreated : true;

    const startDec = timeToDecimal(startTime);
    const endDec = timeToDecimal(endTime);
    const dur = Math.max(0.5, endDec - startDec);
    
    const validChecklist = checklist.filter(i => i.text.trim() !== '');
    const attachmentNotes = (taskAttachments || []).map(
      att => `📎 File Attached by ${currentUserName} [${getCurrentTimestamp()}] (${att.name}):\n${att.url}`
    );
    const initialSeenBy = currentUserName ? [currentUserName] : [];
    const createdAtIso = new Date().toISOString();

    const newTask = {
      id: generateTaskId(),
      title: taskTitle,
      desc: taskDesc,
      company: taskCompany,
      assignees: selectedAssignees,
      date: taskDate,
      endDate: null,
      startTime: hasSpecificTime ? startTime : null,
      endTime: hasSpecificTime ? endTime : null,
      startHour: hasSpecificTime ? startDec : null,
      duration: hasSpecificTime ? dur : null,
      timeLabel: hasSpecificTime ? formatTimeLabel(startTime, endTime) : 'All-Day',
      priority: taskPriority,
      requireChecklist,
      checklist: validChecklist,
      requiresPhoto: effectiveRequiresPhoto,
      requiresComment: effectiveRequiresComment,
      allowAssigneeDeadlineChange,
      recurrenceType: effectiveRecurrence,
      activeDays: effectiveRecurrence === 'fixed' ? activeDays : [],
      cadenceDays: Number(cadenceDays),
      completedDates: [],
      exceptionDates: [],
      rescheduledDates: {},
      inProgressDates: [],
      pausedDates: [],
      createdBy: currentUserName,
      createdByRole: normalizedCreatorRole,
      seenBy: initialSeenBy,
      createdAt: createdAtIso,
      chainedSteps: isAdminUser ? chainedSteps.filter(s => s.title.trim() !== '') : [],
      type: hasSpecificTime ? 'timed' : 'flexible',
      status: 'pending',
      notifyOnComplete: effectiveNotifyOnComplete,
      notifyOnComment: effectiveNotifyOnComment,
      notifyOnDeadlineChange: effectiveNotifyOnDeadlineChange,
      notifyOnTaskCreated: effectiveNotifyOnTaskCreated,
      isLongTerm: effectiveLongTerm,
      propertyName: propertyName || '',
      unitName: propertyName ? (unitName || '') : '',
      requireAiQc: effectiveRequireAiQc,
      aiQcStatus: effectiveRequireAiQc ? 'pending' : 'none',
      aiQcResults: {},
      deletedAt: null,
      deletedBy: null,
      comments: [
        `📌 Task Generated by ${currentUserName} [${getCurrentTimestamp()}]`,
        ...attachmentNotes
      ] 
    };

    selectedAssignees.forEach(assigneeName => {
      dispatchNotification(
        'userName', 
        assigneeName, 
        'new_task',
        `📋 New Task: "${taskTitle}" (${taskCompany})`,
        '📋 New Task Assigned',
        `You have been assigned: "${taskTitle}" (${taskCompany})`,
        newTask.id,
        newTask.date
      );
    });

    if (!isAdminUser && effectiveNotifyOnTaskCreated) {
      dispatchNotification(
        'role',
        'admin',
        'new_task',
        `📋 Employee Task Created: "${taskTitle}" (${taskCompany}) by ${currentUserName}`,
        '📋 New Task Created by Employee',
        `${currentUserName} created "${taskTitle}" (${taskCompany})`,
        newTask.id,
        newTask.date
      );
    }

    setTasks([newTask, ...tasks]);
    resetForm();
    setCurrentView(previousView === 'create' ? 'list' : previousView);

    const dbPayload = {
      ...mapToDb(newTask),
      require_checklist: newTask.requireChecklist,
      checklist: newTask.checklist,
      property_name: newTask.propertyName,
      unit_name: newTask.unitName,
      require_ai_qc: newTask.requireAiQc,
      ai_qc_status: newTask.aiQcStatus,
      in_progress_dates: [],
      paused_dates: [],
      created_by: currentUserName,
      created_by_role: normalizedCreatorRole,
      seen_by: initialSeenBy,
      deleted_at: null,
      deleted_by: null
    };

    const { error } = await supabase.from('tasks').insert(dbPayload);
    if (error) {
      console.error('Supabase Insert Error:', error);
      alert(`Cloud sync error: ${error.message}`);
    }
  };

  const handleOpenModal = (task, instanceDateStr) => {
    let taskForModal = task;

    if (currentUserName && !(task.seenBy || []).includes(currentUserName)) {
      const nextSeenBy = [...new Set([...(task.seenBy || []), currentUserName])];
      taskForModal = { ...task, seenBy: nextSeenBy };
      setTasks(prev =>
        prev.map(t => (String(t.id) === String(task.id) ? { ...t, seenBy: nextSeenBy } : t))
      );
      supabase.from('tasks').update({ seen_by: nextSeenBy }).eq('id', task.id).then(() => {});
    }

    setSelectedTask(taskForModal);
    setSelectedInstanceDate(instanceDateStr || formatDateKey(currentDate));
    setIsEditing(false);
    setExecutionComment('');
    setPhotoUploaded(false);
    setAdditionalNote('');
    setIsDraggingFile(false);

    setTaskTitle(task.title);
    setTaskDesc(task.desc);
    setTaskCompany(task.company || '');
    
    if (task.company && !masterCompanyList.includes(task.company)) {
      setCompanies(prev => [...prev, task.company]);
    }

    setSelectedAssignees(task.assignees || []);
    setTaskPriority(task.priority);
    setTaskDate(task.date || instanceDateStr);
    setHasSpecificTime(task.type === 'timed');
    setStartTime(task.startTime || '09:00');
    setEndTime(task.endTime || '11:00');
    setRecurrenceType(task.recurrenceType || 'once');
    setActiveDays(task.activeDays || []);
    setCadenceDays(task.cadenceDays || 7);
    
    setRequireChecklist(task.requireChecklist || false);
    setChecklist(task.checklist || []);
    setChecklistException('');

    setPropertyName(task.propertyName || '');
    setUnitName(task.unitName || '');
    setRequireAiQc(Boolean(task.requireAiQc));

    setRequiresPhoto(task.requiresPhoto || false);
    setRequiresComment(task.requiresComment || false);
    setAllowAssigneeDeadlineChange(task.allowAssigneeDeadlineChange || false);
    setNotifyOnComplete(task.notifyOnComplete ?? true);
    setNotifyOnComment(task.notifyOnComment ?? true);
    setNotifyOnDeadlineChange(task.notifyOnDeadlineChange ?? true);
    setNotifyOnTaskCreated(task.notifyOnTaskCreated ?? true);
    setIsLongTerm(task.isLongTerm || false);
    setChainedSteps(task.chainedSteps || []);
  };

  const handleSaveChanges = async () => {
    if (!taskTitle.trim()) return alert('Title cannot be empty.');
    if (!taskCompany) return alert('Please select a company for this task.');

    const startDec = timeToDecimal(startTime);
    const endDec = timeToDecimal(endTime);
    const dur = Math.max(0.5, endDec - startDec);
    const todayStr = formatDateKey(new Date());
    
    const validChecklist = checklist.filter(i => i.text.trim() !== '');
    const isStillOverdue = Boolean(taskDate && taskDate.trim() !== '' && taskDate < todayStr && selectedTask.status !== 'completed' && recurrenceType === 'once');

    const editNote = `✏️ Task details modified by ${currentUserName} [${getCurrentTimestamp()}]`;

    const updatedTask = {
      ...selectedTask,
      title: taskTitle,
      desc: taskDesc,
      company: taskCompany,
      assignees: selectedAssignees,
      priority: taskPriority,
      date: taskDate,
      type: hasSpecificTime ? 'timed' : 'flexible',
      startTime: hasSpecificTime ? startTime : null,
      endTime: hasSpecificTime ? endTime : null,
      startHour: hasSpecificTime ? startDec : null,
      duration: hasSpecificTime ? dur : null,
      timeLabel: hasSpecificTime ? formatTimeLabel(startTime, endTime) : 'All-Day',
      recurrenceType,
      activeDays: recurrenceType === 'fixed' ? activeDays : [],
      cadenceDays: Number(cadenceDays),
      rescheduledDates: selectedTask.rescheduledDates || {},
      requireChecklist,
      checklist: validChecklist,
      propertyName: propertyName || '',
      unitName: propertyName ? (unitName || '') : '',
      requireAiQc,
      aiQcStatus: requireAiQc ? (selectedTask.aiQcStatus && selectedTask.aiQcStatus !== 'none' ? selectedTask.aiQcStatus : 'pending') : 'none',
      requiresPhoto,
      requiresComment,
      allowAssigneeDeadlineChange,
      notifyOnComplete,
      notifyOnComment,
      notifyOnDeadlineChange,
      notifyOnTaskCreated,
      chainedSteps: chainedSteps.filter(s => s.title.trim() !== ''),
      isOverdue: isStillOverdue,
      overdueNotified: isStillOverdue,
      isLongTerm,
      comments: [...(selectedTask.comments || []), editNote] 
    };

    setTasks(tasks.map(t => t.id === selectedTask.id ? updatedTask : t));

    const dbPayload = {
      ...mapToDb(updatedTask),
      require_checklist: updatedTask.requireChecklist,
      checklist: updatedTask.checklist,
      property_name: updatedTask.propertyName,
      unit_name: updatedTask.unitName,
      require_ai_qc: updatedTask.requireAiQc,
      ai_qc_status: updatedTask.aiQcStatus
    };

    const { error } = await supabase.from('tasks').update(dbPayload).eq('id', updatedTask.id);
    if (error) {
      console.error('Supabase Update Error:', error);
      alert(`Cloud sync error: ${error.message}`);
    }

    selectedAssignees.forEach(assigneeName => {
      dispatchNotification(
        'userName', 
        assigneeName, 
        'update',
        `✏️ Updated: "${taskTitle}" details modified by Admin`,
        '✏️ Task Updated by Admin',
        `Details updated for "${taskTitle}"`,
        updatedTask.id,
        updatedTask.date
      );
    });

    setSelectedTask(updatedTask);
    setIsEditing(false);
  };

  // Soft-delete task into the 30-day Trash bin (preserves proof photos & history until permanently deleted)
  const handleDeleteTask = async (id) => {
    const taskToDelete = tasks.find(t => t.id === id);
    const deletedAt = new Date().toISOString();
    const deletedBy = currentUserName || 'Team Member';

    setTasks(prev =>
      prev.map(t =>
        String(t.id) === String(id)
          ? { ...t, deletedAt, deletedBy }
          : t
      )
    );

    const { error } = await supabase
      .from('tasks')
      .update({ deleted_at: deletedAt, deleted_by: deletedBy })
      .eq('id', id);

    if (error) console.error('Supabase Soft-Delete Error:', error);

    if (taskToDelete && taskToDelete.assignees) {
      taskToDelete.assignees.forEach(assigneeName => {
        dispatchNotification(
          'userName', 
          assigneeName, 
          'delete',
          `🗑️ Moved to Trash: "${taskToDelete.title}" (recoverable for 30 days)`,
          '🗑️ Task Removed',
          `"${taskToDelete.title}" was moved to the 30-day Trash bin.`,
          null,
          null
        );
      });
    }

    setSelectedTask(null);
  };

  const handleRestoreTask = async (task) => {
    const { error } = await supabase
      .from('tasks')
      .update({ deleted_at: null, deleted_by: null })
      .eq('id', task.id);

    if (error) return alert(`Restore failed: ${error.message}`);

    setTasks(prev =>
      prev.map(t =>
        String(t.id) === String(task.id)
          ? { ...t, deletedAt: null, deletedBy: null }
          : t
      )
    );
  };

  const handlePermanentDeleteTask = async (taskId) => {
    const target = tasks.find(t => String(t.id) === String(taskId));
    if (target?.comments) {
      const proofUrls = extractTaskProofUrls(target.comments);
      if (proofUrls.length > 0) {
        await deleteStorageUrls(proofUrls);
      }
    }

    const { error } = await supabase.from('tasks').delete().eq('id', taskId);
    if (error) return alert(`Permanent delete failed: ${error.message}`);
    setTasks(prev => prev.filter(t => String(t.id) !== String(taskId)));
  };

  const handleEmptyExpiredTrash = async () => {
    const cutoffIso = new Date(Date.now() - THIRTY_DAYS_MS).toISOString();
    const expiredTasks = tasks.filter(
      t => t.deletedAt && new Date(t.deletedAt).toISOString() < cutoffIso
    );

    const orphanUrls = expiredTasks.flatMap(t => extractTaskProofUrls(t.comments));
    if (orphanUrls.length > 0) {
      await deleteStorageUrls(orphanUrls);
    }

    await supabase
      .from('tasks')
      .delete()
      .not('deleted_at', 'is', null)
      .lt('deleted_at', cutoffIso);

    setTasks(prev =>
      prev.filter(t => !t.deletedAt || new Date(t.deletedAt).toISOString() >= cutoffIso)
    );
  };

  const handleConfirmMergeTasks = async (sourceTasks, newTitle) => {
    if (userRole !== 'admin' || sourceTasks.length < 2) return;

    const primary = sourceTasks[0];
    const nowStamp = getCurrentTimestamp();

    const combinedDesc = sourceTasks
      .filter(t => (t.desc || '').trim())
      .map(t => `[${t.title}]: ${t.desc.trim()}`)
      .join('\n\n');

    const combinedComments = [
      ...sourceTasks.flatMap(t =>
        (Array.isArray(t.comments) ? t.comments : []).map(c =>
          c.startsWith('[From ') ? c : `[From "${t.title}"] ${c}`
        )
      ),
      `🔀 Merged ${sourceTasks.length} tasks (${sourceTasks.map(t => `"${t.title}"`).join(', ')}) by ${currentUserName} [${nowStamp}]`
    ];

    const combinedChecklist = sourceTasks.flatMap((t, tIdx) =>
      (Array.isArray(t.checklist) ? t.checklist : []).map((item, iIdx) => ({
        ...item,
        id: `mrg-${Date.now()}-${tIdx}-${iIdx}`,
        text: item.text || item.label || ''
      }))
    );

    const combinedAssignees = Array.from(
      new Set(sourceTasks.flatMap(t => (Array.isArray(t.assignees) ? t.assignees : [])))
    );

    const mergedAiQcResults = Object.assign(
      {},
      ...sourceTasks.map(t => (t.aiQcResults && typeof t.aiQcResults === 'object' ? t.aiQcResults : {}))
    );

    const mergedTask = {
      ...primary,
      id: generateTaskId(),
      title: newTitle,
      desc: combinedDesc,
      assignees: combinedAssignees,
      priority: sourceTasks.some(t => t.priority === 'High') ? 'High' : primary.priority || 'Standard',
      requireChecklist: sourceTasks.some(t => t.requireChecklist) || combinedChecklist.length > 0,
      checklist: combinedChecklist,
      requiresPhoto: sourceTasks.some(t => t.requiresPhoto),
      requiresComment: sourceTasks.some(t => t.requiresComment),
      requireAiQc: sourceTasks.some(t => t.requireAiQc),
      allowAssigneeDeadlineChange: sourceTasks.every(t => t.allowAssigneeDeadlineChange !== false),
      notifyOnComplete: sourceTasks.some(t => t.notifyOnComplete !== false),
      notifyOnComment: sourceTasks.some(t => t.notifyOnComment !== false),
      notifyOnDeadlineChange: sourceTasks.some(t => t.notifyOnDeadlineChange !== false),
      notifyOnTaskCreated: sourceTasks.some(t => t.notifyOnTaskCreated !== false),
      aiQcResults: mergedAiQcResults,
      comments: combinedComments,
      createdBy: currentUserName || primary.createdBy,
      createdByRole: String(userRole || 'admin').toLowerCase().trim(),
      seenBy: currentUserName ? [currentUserName] : [],
      createdAt: new Date().toISOString(),
      deletedAt: null,
      deletedBy: null
    };

    const dbPayload = {
      ...mapToDb(mergedTask),
      require_checklist: mergedTask.requireChecklist,
      checklist: mergedTask.checklist,
      property_name: mergedTask.propertyName || '',
      unit_name: mergedTask.unitName || '',
      require_ai_qc: Boolean(mergedTask.requireAiQc),
      ai_qc_status: mergedTask.aiQcStatus || 'none',
      deleted_at: null,
      deleted_by: null
    };

    const { error: insErr } = await supabase.from('tasks').insert(dbPayload);
    if (insErr) return alert(`Merge failed: ${insErr.message}`);

    const deletedAt = new Date().toISOString();
    const deletedBy = `${currentUserName} (Merged into "${newTitle}")`;
    const sourceIds = sourceTasks.map(t => String(t.id));

    const { error: softDelErr } = await supabase
      .from('tasks')
      .update({ deleted_at: deletedAt, deleted_by: deletedBy })
      .in('id', sourceIds);

    if (softDelErr) {
      alert(`Merged task created, but could not remove original tasks: ${softDelErr.message}`);
      return;
    }

    setTasks(prev => {
      const withoutDup = prev.filter(t => String(t.id) !== String(mergedTask.id));
      return [
        mergedTask,
        ...withoutDup.map(t =>
          sourceIds.includes(String(t.id)) ? { ...t, deletedAt, deletedBy } : t
        )
      ];
    });

    alert(`✓ Merged ${sourceTasks.length} tasks into "${newTitle}"!`);
  };

  const handlePostOpenComment = async (id) => {
    if (!openCommentInput.trim()) return;
    
    const commentText = `💬 ${currentUserName} [${getCurrentTimestamp()}]:\n${openCommentInput}`;
    
    setTasks(tasks.map(t => t.id === id ? { ...t, comments: [...(t.comments || []), commentText] } : t));
    setSelectedTask(prev => ({ ...prev, comments: [...(prev.comments || []), commentText] }));
    
    const target = tasks.find(t => t.id === id);
    if (target) {
      const updatedComments = [...(target.comments || []), commentText];
      await supabase.from('tasks').update({ comments: updatedComments }).eq('id', id);
    }

    if (userRole === 'employee') {
      if (selectedTask?.notifyOnComment !== false) {
        dispatchNotification(
          'role',
          'admin',
          'comment',
          `💬 New Note on "${selectedTask.title}" by ${currentUserName}`,
          '💬 New Execution Note',
          `${currentUserName} commented on "${selectedTask.title}"`,
          selectedTask.id,
          selectedInstanceDate
        );
      }
    } else {
      (selectedTask.assignees || []).forEach(assigneeName => {
        dispatchNotification(
          'userName',
          assigneeName,
          'comment',
          `💬 Admin Update: New note on "${selectedTask.title}"`,
          '💬 Task Update',
          `Admin ${currentUserName} added a note to "${selectedTask.title}"`,
          selectedTask.id,
          selectedInstanceDate
        );
      });
    }

    setExecutionComment('');
  };

  const handleFileUpload = async (file) => {
    if (!file) return;

    if (file.type.startsWith('image/')) {
      file = await compressImage(file, 1280, 1280, 0.7);
    }

    const fileExt = file.name.split('.').pop() || 'jpg';
    const fileName = `${selectedTask.id}-${Date.now()}.${fileExt}`;

    const { error: uploadErr } = await supabase.storage
      .from('task-proofs')
      .upload(fileName, file);

    if (uploadErr) {
      alert(`Upload failed: ${uploadErr.message}`);
      return;
    }

    const { data: { publicUrl } } = supabase.storage
      .from('task-proofs')
      .getPublicUrl(fileName);

    const fileNote = `📎 File Attached by ${currentUserName} [${getCurrentTimestamp()}] (${file.name}):\n${publicUrl}`;
    const updatedComments = [...(selectedTask.comments || []), fileNote];
    const updatedTask = { ...selectedTask, comments: updatedComments };

    setSelectedTask(updatedTask);
    setTasks(tasks.map(t => t.id === selectedTask.id ? updatedTask : t));
    setPhotoUploaded(true);

    await supabase.from('tasks').update(mapToDb(updatedTask)).eq('id', selectedTask.id);

    if (userRole === 'employee') {
      if (selectedTask?.notifyOnComment !== false) {
        dispatchNotification(
          'role',
          'admin',
          'photo',
          `📎 File Uploaded for "${selectedTask.title}" by ${currentUserName}`,
          '📎 Proof File Uploaded',
          `${currentUserName} attached ${file.name} to "${selectedTask.title}"`,
          selectedTask.id,
          selectedInstanceDate
        );
      }
    } else {
      (selectedTask.assignees || []).forEach(assigneeName => {
        dispatchNotification(
          'userName',
          assigneeName,
          'photo',
          `📎 Admin Upload: File added to "${selectedTask.title}"`,
          '📎 File Attached',
          `Admin ${currentUserName} attached ${file.name} to "${selectedTask.title}"`,
          selectedTask.id,
          selectedInstanceDate
        );
      });
    }
  };

  const handleInitiateCompletion = () => {
    const hasAttachments = selectedTask.comments && selectedTask.comments.some(c => c.includes('📎 File Attached') || c.includes('📎 Proof Attached'));
    
    if (selectedTask.requiresPhoto && !photoUploaded && !hasAttachments) {
      return alert('Mandatory proof attachment required before completing this task.');
    }
    if (selectedTask.requiresComment && !openCommentInput.trim() && (!selectedTask.comments || selectedTask.comments.length === 0)) {
      return alert('Execution notes required to complete this task.');
    }

    if (selectedTask.requireChecklist) {
      const hasIncomplete = selectedTask.checklist?.some(item => !(item.completedDates || []).includes(selectedInstanceDate));
      if (hasIncomplete && !checklistException.trim()) {
        return alert('Mandatory checklist items are unchecked. Please complete them or provide an exception reason below the checklist.');
      }
    }
    
    setCompletionPrompt({
      showForm: false,
      title: '', 
      desc: '',
      assignee: selectedTask.assignees[0] || (teamMembers[0]?.name || currentUserName),
      targetDate: formatDateKey(new Date()),
      attachments: []
    });
  };

  const executeCompletion = async (withFollowUp) => {
    const noteText = openCommentInput.trim() 
      ? `💬 ${currentUserName} [${getCurrentTimestamp()}]:\n${openCommentInput}`
      : null;

    if (withFollowUp && completionPrompt) {
      if (!completionPrompt.title.trim()) {
        return alert("Please enter a title for the sub task.");
      }
    }

    const todayStrForCompletion = formatDateKey(new Date());
    const normalizedActorRole = String(userRole || '').toLowerCase().trim() || 'employee';
    const actorSeenBy = currentUserName ? [currentUserName] : [];
    const nowIso = new Date().toISOString();

    const hasIncompleteChecklist = selectedTask.requireChecklist && selectedTask.checklist?.some(item => !(item.completedDates || []).includes(selectedInstanceDate));
    const exceptionNote = (hasIncompleteChecklist && checklistException.trim()) ? `\n⚠️ Checklist Exception: ${checklistException.trim()}` : '';
    let completionNote = `✅ Marked Complete by ${currentUserName} [${getCurrentTimestamp()}]${exceptionNote}`;

    const payloadQueue = [];

    // --- PROPERTY / ROOM WORKFLOW TIMELINE ENGINE (STAGE 2+ & 30-MIN CHECK-IN CUTOFF) ---
    let liveStages = Array.isArray(selectedTask.workflowStages) ? selectedTask.workflowStages : [];
    let turnoverManagerName = '';
    let effectiveCheckinTime = selectedTask.sameDayCheckinTime || null;

    if (selectedTask.propertyId || selectedTask.propertyName) {
      const propQuery = selectedTask.propertyId
        ? supabase.from('properties').select('*').eq('id', selectedTask.propertyId).single()
        : supabase.from('properties').select('*').eq('name', selectedTask.propertyName).single();
      const { data: liveProp } = await propQuery;
      if (liveProp) {
        if (Array.isArray(liveProp.workflow_stages) && liveProp.workflow_stages.length > 0) {
          liveStages = liveProp.workflow_stages;
        }
        turnoverManagerName = (liveProp.turnover_manager || '').trim();
        if (effectiveCheckinTime && liveProp.default_checkin_time) {
          effectiveCheckinTime = liveProp.default_checkin_time;
        }
      }
    }

    if (selectedTask.icalUnitId) {
      const { data: liveUnit } = await supabase
        .from('property_units')
        .select('use_custom_workflow, workflow_stages')
        .eq('id', selectedTask.icalUnitId)
        .single();
      if (liveUnit?.use_custom_workflow) {
        liveStages = Array.isArray(liveUnit.workflow_stages) ? liveUnit.workflow_stages : [];
      }
    }

    const currentStageIdx = Number(selectedTask.workflowStageIndex || 0);
    const nextStageIdx = currentStageIdx + 1;

    if (liveStages.length > nextStageIdx) {
      const nextStage = liveStages[nextStageIdx];
      const stageTargetDate = selectedInstanceDate || selectedTask.date || todayStrForCompletion;

      let blockedByCheckinCutoff = false;
      let currentAzTimeLabel = '';

      if (nextStage.requiresRoomAccess && effectiveCheckinTime) {
        const azDateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix' }).format(new Date());
        if (stageTargetDate <= azDateStr) {
          const azTimeParts = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'America/Phoenix',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
          }).format(new Date()).split(':').map(Number);

          const nowMins = azTimeParts[0] * 60 + azTimeParts[1];
          const [ciH, ciM] = effectiveCheckinTime.split(':').map(Number);
          const checkinMins = ciH * 60 + ciM;
          const cutoffMins = checkinMins - 30;

          currentAzTimeLabel = new Date().toLocaleTimeString('en-US', {
            timeZone: 'America/Phoenix',
            hour: 'numeric',
            minute: '2-digit'
          });

          if (nowMins > cutoffMins) {
            blockedByCheckinCutoff = true;
          }
        }
      }

      if (blockedByCheckinCutoff) {
        const haltMsg = `⚠️ Turnover Chain Halted — ${selectedTask.unitName || selectedTask.title}: Stage ${currentStageIdx + 1} (${selectedTask.templateName || selectedTask.title}) finished at ${currentAzTimeLabel} (within 30 mins of ${formatTimeLabel(effectiveCheckinTime, effectiveCheckinTime).split(' - ')[0]} check-in). Stopped before Stage ${nextStageIdx + 1} (${nextStage.templateTitle}).`;
        completionNote += `\n${haltMsg}`;

        const alertReceiver = turnoverManagerName || 'admin';
        await dispatchNotification(
          turnoverManagerName ? 'userName' : 'role',
          alertReceiver,
          'deadline',
          haltMsg,
          '⚠️ Turnover Chain Halted (Check-In Cutoff)',
          haltMsg,
          selectedTask.id,
          stageTargetDate
        );

        if (turnoverManagerName) {
          fetch(`${API_BASE_URL}/api/slack-alert`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              targetMemberName: turnoverManagerName,
              message: haltMsg
            })
          }).catch(() => {});
        }
      } else {
        let nextTpl = null;
        if (nextStage.templateId) {
          const { data: tplById } = await supabase
            .from('task_templates')
            .select('*')
            .eq('id', nextStage.templateId)
            .single();
          nextTpl = tplById;
        }
        if (!nextTpl && nextStage.templateTitle) {
          const { data: tplByName } = await supabase
            .from('task_templates')
            .select('*')
            .eq('name', nextStage.templateTitle)
            .limit(1)
            .single();
          nextTpl = tplByName;
        }

        const nextTplLabel = (nextTpl?.name || nextStage.templateTitle || 'Next Stage').trim();
        const nextTplAssignees =
          Array.isArray(nextTpl?.assignees) && nextTpl.assignees.length > 0
            ? nextTpl.assignees
            : turnoverManagerName
            ? [turnoverManagerName]
            : selectedTask.assignees;

        const nextChecklist = Array.isArray(nextTpl?.checklist)
          ? nextTpl.checklist.map(item => ({
              id: generateTaskId(),
              text: typeof item === 'string' ? item : item.text || '',
              completedDates: []
            }))
          : [];

        const unitPrefix = selectedTask.unitName ? `${selectedTask.unitName} - ` : '';
        const nextStageTitle = `${unitPrefix}${nextTplLabel}`;

        const spawnedStageTask = {
          id: generateTaskId(),
          title: nextStageTitle,
          desc: nextTpl?.description || `Workflow Stage ${nextStageIdx + 1} of ${liveStages.length} triggered upon completion of "${selectedTask.title}".`,
          company: nextTpl?.company || selectedTask.company,
          templateName: nextTplLabel,
          assignees: nextTplAssignees,
          date: stageTargetDate,
          endDate: null,
          startTime: null,
          endTime: null,
          startHour: null,
          duration: null,
          timeLabel: 'All-Day',
          priority: effectiveCheckinTime ? 'High' : (nextTpl?.priority || 'Standard'),
          requireChecklist: Boolean(nextTpl?.require_checklist ?? nextChecklist.length > 0),
          checklist: nextChecklist,
          requiresPhoto: Boolean(nextTpl?.requires_photo ?? false),
          requiresComment: Boolean(nextTpl?.requires_comment ?? false),
          allowAssigneeDeadlineChange: Boolean(nextTpl?.allow_deadline_change ?? true),
          recurrenceType: 'once',
          activeDays: [],
          cadenceDays: 14,
          completedDates: [],
          exceptionDates: [],
          rescheduledDates: {},
          inProgressDates: [],
          pausedDates: [],
          createdBy: currentUserName,
          createdByRole: 'admin',
          seenBy: actorSeenBy,
          createdAt: nowIso,
          chainedSteps: [],
          type: 'flexible',
          taskType: 'turnover',
          status: 'pending',
          isOverdue: false,
          parentTaskId: selectedTask.id,
          parentTaskTitle: selectedTask.title,
          parentInstanceDate: stageTargetDate,
          notifyOnComplete: true,
          notifyOnComment: true,
          notifyOnDeadlineChange: true,
          notifyOnTaskCreated: true,
          isLongTerm: false,
          propertyId: selectedTask.propertyId || null,
          propertyName: selectedTask.propertyName || '',
          unitName: selectedTask.unitName || '',
          icalUnitId: selectedTask.icalUnitId || null,
          workflowStageIndex: nextStageIdx,
          workflowStages: liveStages,
          sameDayCheckinTime: effectiveCheckinTime,
          requireAiQc: Boolean(nextTpl?.require_ai_qc ?? false),
          aiQcStatus: nextTpl?.require_ai_qc ? 'pending' : 'none',
          aiQcResults: {},
          deletedAt: null,
          deletedBy: null,
          comments: [
            `⛓️ Workflow Stage ${nextStageIdx + 1} of ${liveStages.length} auto-spawned after "${selectedTask.title}" was completed by ${currentUserName} [${getCurrentTimestamp()}]`
          ]
        };

        payloadQueue.push({ action: 'insert', data: spawnedStageTask });

        (nextTplAssignees || []).forEach(assigneeName => {
          dispatchNotification(
            'userName',
            assigneeName,
            'subtask',
            `⛓️ Ready for Stage ${nextStageIdx + 1}: "${nextStageTitle}" (${selectedTask.propertyName || selectedTask.company})`,
            `⛓️ ${nextTplLabel} Ready`,
            `"${selectedTask.title}" finished — "${nextStageTitle}" is now ready for you.`,
            spawnedStageTask.id,
            stageTargetDate
          );
        });
      }
    }

    let updatedTasks = tasks.map(t => {
      if (t.id === selectedTask.id) {
        if (t.status === 'completed' && t.recurrenceType === 'once') return t;

        const newComments = noteText 
          ? [...(t.comments || []), noteText, completionNote] 
          : [...(t.comments || []), completionNote];

        const cleanedInProgress = (t.inProgressDates || []).filter(d => d !== selectedInstanceDate);
        const cleanedPaused = (t.pausedDates || []).filter(d => d !== selectedInstanceDate);

        if (t.recurrenceType === 'once') {
          return { ...t, status: 'completed', isOverdue: false, inProgressDates: [], pausedDates: [], completedDates: [todayStrForCompletion], comments: newComments };
        } else {
          const updatedCompletedDates = [...new Set([...(t.completedDates || []), selectedInstanceDate])];
          const nextStatus = cleanedInProgress.length > 0 ? 'in_progress' : (cleanedPaused.length > 0 ? 'paused' : 'pending');
          return {
            ...t,
            status: nextStatus,
            inProgressDates: cleanedInProgress,
            pausedDates: cleanedPaused,
            completedDates: updatedCompletedDates,
            isOverdue: false,
            comments: newComments
          };
        }
      }
      return t;
    });

    if (selectedTask?.notifyOnComplete !== false) {
      dispatchNotification(
        'role',
        'admin',
        'completion',
        `✓ Task Completed: "${selectedTask.title}" by ${currentUserName}`,
        '✓ Task Completed',
        `"${selectedTask.title}" marked complete by ${currentUserName}`,
        selectedTask.id,
        selectedInstanceDate
      );
    }

    if (withFollowUp && completionPrompt) {
      const targetDate = completionPrompt.targetDate || formatDateKey(new Date());
      const subTaskAttachments = Array.isArray(completionPrompt.attachments) ? completionPrompt.attachments : [];
      const attachmentNotes = subTaskAttachments.map(
        att => `📎 File Attached by ${currentUserName} [${getCurrentTimestamp()}] (${att.name}):\n${att.url}`
      );

      const newAdHocTask = {
        id: generateTaskId(),
        title: completionPrompt.title,
        desc: completionPrompt.desc || `Ad-hoc sub task from: "${selectedTask.title}"`,
        company: selectedTask.company,
        assignees: [completionPrompt.assignee],
        date: targetDate,
        endDate: null,
        startTime: null,
        endTime: null,
        startHour: null,
        duration: null,
        timeLabel: 'All-Day',
        priority: selectedTask.priority || 'Standard',
        requireChecklist: false,
        checklist: [],
        requiresPhoto: false,
        requiresComment: false,
        allowAssigneeDeadlineChange: selectedTask.allowAssigneeDeadlineChange || false,
        recurrenceType: 'once',
        activeDays: [],
        cadenceDays: 14,
        completedDates: [],
        exceptionDates: [],
        rescheduledDates: {},
        inProgressDates: [],
        pausedDates: [],
        createdBy: currentUserName,
        createdByRole: normalizedActorRole,
        seenBy: actorSeenBy,
        createdAt: nowIso,
        chainedSteps: [],
        type: 'flexible',
        status: 'pending',
        isOverdue: false,
        parentTaskId: selectedTask.id,
        parentTaskTitle: selectedTask.title,
        parentInstanceDate: selectedInstanceDate,
        notifyOnComplete: true,
        notifyOnComment: true,
        notifyOnDeadlineChange: true,
        notifyOnTaskCreated: true,
        isLongTerm: false,
        propertyName: '',
        unitName: '',
        requireAiQc: false,
        aiQcStatus: 'none',
        deletedAt: null,
        deletedBy: null,
        comments: [
          `📌 Sub-task deployed by ${currentUserName} upon completion of "${selectedTask.title}" [${getCurrentTimestamp()}]`,
          ...attachmentNotes
        ]
      };

      if (selectedTask?.notifyOnTaskCreated !== false) {
        dispatchNotification(
          'role',
          'admin',
          'subtask',
          `➕ New Sub Task Spawned: "${completionPrompt.title}"`,
          '➕ Sub Task Spawned',
          `${currentUserName} created follow-up task: "${completionPrompt.title}"`,
          newAdHocTask.id,
          targetDate
        );
      }

      payloadQueue.push({ action: 'insert', data: newAdHocTask });
      alert(`Sub task "${completionPrompt.title}" deployed to backlog/schedule for ${targetDate}.`);
    }

    if (selectedTask.recurrenceType === 'completion') {
      const nextDueDate = addDaysToDateStr(selectedInstanceDate, selectedTask.cadenceDays || 14);
      const nextInstanceTask = {
        ...selectedTask,
        id: generateTaskId(),
        date: nextDueDate,
        endDate: null,
        completedDates: [],
        exceptionDates: [],
        rescheduledDates: {},
        inProgressDates: [],
        pausedDates: [],
        seenBy: actorSeenBy,
        createdAt: nowIso,
        status: 'pending',
        isOverdue: false,
        aiQcStatus: selectedTask.requireAiQc ? 'pending' : 'none',
        deletedAt: null,
        deletedBy: null,
        comments: [`🔄 Interval series re-deployed ${selectedTask.cadenceDays || 14} days after completion [${getCurrentTimestamp()}]`]
      };
      payloadQueue.push({ action: 'insert', data: nextInstanceTask });
    }

    if (selectedTask.chainedSteps && selectedTask.chainedSteps.length > 0) {
      const nextStep = selectedTask.chainedSteps[0];
      const targetDate = addDaysToDateStr(selectedInstanceDate, nextStep.relativeDays || 0);
      const stepAssignees = nextStep.assignee === 'Same as Parent' ? selectedTask.assignees : [nextStep.assignee];

      const chainedTask = {
        id: generateTaskId(),
        title: nextStep.title || 'Follow-up Task',
        desc: nextStep.desc || `Chained step from completed task: "${selectedTask.title}"`,
        company: selectedTask.company,
        assignees: stepAssignees,
        date: targetDate,
        endDate: null,
        startTime: '09:00',
        endTime: '10:00',
        startHour: 9,
        duration: 1,
        timeLabel: '09:00 AM - 10:00 AM',
        priority: nextStep.priority || 'Standard',
        requireChecklist: false,
        checklist: [],
        requiresPhoto: nextStep.requiresPhoto || false,
        requiresComment: nextStep.requiresComment || false,
        allowAssigneeDeadlineChange: false,
        recurrenceType: 'once',
        activeDays: [],
        cadenceDays: 14,
        completedDates: [],
        exceptionDates: [],
        rescheduledDates: {},
        inProgressDates: [],
        pausedDates: [],
        createdBy: currentUserName,
        createdByRole: 'admin',
        seenBy: actorSeenBy,
        createdAt: nowIso,
        chainedSteps: selectedTask.chainedSteps.slice(1),
        type: 'timed',
        status: 'pending',
        isOverdue: false,
        parentTaskId: selectedTask.id,
        parentTaskTitle: selectedTask.title,
        parentInstanceDate: selectedInstanceDate,
        notifyOnComplete: true,
        notifyOnComment: true,
        notifyOnDeadlineChange: true,
        notifyOnTaskCreated: true,
        isLongTerm: false,
        propertyName: '',
        unitName: '',
        requireAiQc: false,
        aiQcStatus: 'none',
        deletedAt: null,
        deletedBy: null,
        comments: [`⚙️ Pre-configured workflow step triggered by "${selectedTask.title}" [${getCurrentTimestamp()}]`]
      };
      payloadQueue.push({ action: 'insert', data: chainedTask });
    }

    const newlyInserted = payloadQueue.filter(p => p.action === 'insert').map(p => p.data);
    if (newlyInserted.length > 0) {
      updatedTasks = [...newlyInserted, ...updatedTasks];
    }

    setTasks(updatedTasks);
    
    const masterTarget = updatedTasks.find(t => t.id === selectedTask.id);
    if (masterTarget) {
      await supabase.from('tasks').update(mapToDb(masterTarget)).eq('id', masterTarget.id);
    }

    for (let p of payloadQueue) {
      const dbPayload = {
        ...mapToDb(p.data),
        require_checklist: p.data.requireChecklist,
        checklist: p.data.checklist,
        property_id: p.data.propertyId || null,
        property_name: p.data.propertyName || '',
        unit_name: p.data.unitName || '',
        ical_unit_id: p.data.icalUnitId || null,
        workflow_stage_index: p.data.workflowStageIndex || 0,
        workflow_stages: p.data.workflowStages || [],
        same_day_checkin_time: p.data.sameDayCheckinTime || null,
        require_ai_qc: Boolean(p.data.requireAiQc),
        ai_qc_status: p.data.aiQcStatus || 'none',
        deleted_at: null,
        deleted_by: null
      };
      await supabase.from('tasks').insert(dbPayload);
    }

    setCompletionPrompt(null);
    setSelectedTask(null);
    setChecklistException('');
  };

  const handleAppendNote = async (id) => {
    if (!additionalNote.trim()) return;

    const noteText = `💬 ${currentUserName} (Follow-up) [${getCurrentTimestamp()}]:\n${additionalNote}`;
    setTasks(tasks.map(t => t.id === id ? { ...t, comments: [...(t.comments || []), noteText] } : t));
    
    const target = tasks.find(t => t.id === id);
    if (target) {
      const updatedComments = [...(target.comments || []), noteText];
      await supabase.from('tasks').update({ comments: updatedComments }).eq('id', id);
    }

    if (userRole === 'employee') {
      if (selectedTask?.notifyOnComment !== false) {
        dispatchNotification(
          'role',
          'admin',
          'comment',
          `💬 Follow-up Note on "${selectedTask.title}" by ${currentUserName}`,
          '💬 New Execution Note',
          `${currentUserName} added a follow-up note to "${selectedTask.title}"`,
          selectedTask.id,
          selectedInstanceDate
        );
      }
    } else {
      (selectedTask.assignees || []).forEach(assigneeName => {
        dispatchNotification(
          'userName',
          assigneeName,
          'comment',
          `💬 Admin Update: Follow-up note on "${selectedTask.title}"`,
          '💬 Task Update',
          `Admin ${currentUserName} added a follow-up note to "${selectedTask.title}"`,
          selectedTask.id,
          selectedInstanceDate
        );
      });
    }

    setAdditionalNote('');
    setSelectedTask(prev => ({ ...prev, comments: [...(prev.comments || []), noteText] }));
  };

  const handleReopenTask = async (id, mode = 'single') => {
    const target = tasks.find(t => t.id === id);
    if (!target) return;

    const instanceDate = selectedInstanceDate || target.date;

    if (target.recurrenceType === 'once') {
      const reopenNote = `⏪ Task reopened by ${currentUserName} [${getCurrentTimestamp()}]`;
      const updatedOnce = {
        ...target,
        status: 'pending',
        completedDates: [],
        comments: [...(target.comments || []), reopenNote]
      };
      setTasks(prev => prev.map(t => t.id === id ? updatedOnce : t));
      await supabase.from('tasks').update(mapToDb(updatedOnce)).eq('id', id);
      setSelectedTask(null);
      return;
    }

    if (mode === 'single' && target.endDate && instanceDate > target.endDate) {
      const reopenNote = `⏪ Single occurrence (${instanceDate}) reopened from ended series by ${currentUserName} [${getCurrentTimestamp()}]`;
      const standaloneReopened = {
        ...target,
        id: generateTaskId(),
        date: instanceDate,
        endDate: null,
        recurrenceType: 'once',
        activeDays: [],
        status: 'pending',
        completedDates: [],
        exceptionDates: [],
        rescheduledDates: {},
        inProgressDates: [],
        pausedDates: [],
        parentTaskId: target.id,
        parentTaskTitle: target.title,
        parentInstanceDate: instanceDate,
        deletedAt: null,
        deletedBy: null,
        comments: [...(target.comments || []), reopenNote]
      };

      const updatedMaster = {
        ...target,
        completedDates: (target.completedDates || []).filter(d => d !== instanceDate),
        comments: [...(target.comments || []), reopenNote]
      };

      setTasks(prev => [standaloneReopened, ...prev.map(t => t.id === id ? updatedMaster : t)]);
      await supabase.from('tasks').update(mapToDb(updatedMaster)).eq('id', id);
      await supabase.from('tasks').insert(mapToDb(standaloneReopened));
      setSelectedTask(null);
      return;
    }

    const shouldRestartSeries = mode === 'restart_series';
    const reopenNote = shouldRestartSeries
      ? `🔄 Occurrence (${instanceDate}) reopened & recurring series restarted by ${currentUserName} [${getCurrentTimestamp()}]`
      : `⏪ Occurrence (${instanceDate}) reopened by ${currentUserName} [${getCurrentTimestamp()}]`;

    const updatedRecurring = {
      ...target,
      endDate: shouldRestartSeries ? null : target.endDate,
      completedDates: (target.completedDates || []).filter(d => d !== instanceDate),
      exceptionDates: (target.exceptionDates || []).filter(d => d !== instanceDate),
      comments: [...(target.comments || []), reopenNote]
    };

    setTasks(prev => prev.map(t => t.id === id ? updatedRecurring : t));
    await supabase
      .from('tasks')
      .update({
        ...mapToDb(updatedRecurring),
        end_date: shouldRestartSeries ? null : (target.endDate || null)
      })
      .eq('id', id);

    setSelectedTask(null);
  };

  const renderComment = (commentText, index) => {
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const hasUrl = urlRegex.test(commentText);

    if (!hasUrl) {
      return (
        <div key={index} className="text-xs text-gray-700 bg-gray-50 p-1.5 rounded border border-gray-200 shadow-2xs whitespace-pre-wrap">
          {commentText}
        </div>
      );
    }

    const match = commentText.match(/(https?:\/\/[^\s]+)/);
    const url = match ? match[0] : '';
    const textBeforeUrl = commentText.split(url)[0];
    const textAfterUrl = commentText.split(url)[1] || '';
    const isImage = /\.(jpg|jpeg|png|webp|gif)($|\?)/i.test(url);

    return (
      <div key={index} className="text-xs text-gray-700 bg-gray-50 p-2 rounded border border-gray-200 shadow-2xs flex flex-col gap-1.5 whitespace-pre-wrap">
        <div className="flex items-center justify-between flex-wrap gap-1">
          <span className="font-semibold">{textBeforeUrl}</span>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-bold text-blue-600 hover:underline flex items-center gap-1 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 shrink-0"
          >
            🔗 Open / Download File
          </a>
        </div>
        {isImage && (
          <a href={url} target="_blank" rel="noopener noreferrer" className="block mt-1">
            <img
              src={url}
              alt="Proof of Work Attachment"
              className="max-h-40 rounded border border-gray-300 object-cover hover:opacity-90 transition shadow-xs"
            />
          </a>
        )}
        {textAfterUrl.trim() && (
          <div className={`p-1.5 rounded text-[11px] font-bold ${
            textAfterUrl.includes('✅ AI QC Passed')
              ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
              : textAfterUrl.includes('❌ AI QC Failed')
              ? 'bg-red-100 text-red-900 border border-red-300'
              : 'bg-gray-100 text-gray-800'
          }`}>
            {textAfterUrl.trim()}
          </div>
        )}
      </div>
    );
  };

  const markAllNotifsRead = async () => {
    const unreadIds = notifications.filter(n => !n.read).map(n => n.id);
    if (unreadIds.length === 0) return;
    
    setNotifications(notifications.map(n => ({ ...n, read: true })));
    await supabase.from('notifications').update({ read: true }).in('id', unreadIds);
  };

  const unreadNotifCount = notifications.filter(n => !n.read).length;

  const getPriorityStyle = (priority) => {
    switch (priority) {
      case 'High': return { border: 'border-red-500', badge: 'bg-red-100 text-red-800' };
      case 'Standard':
      default: return { border: 'border-emerald-500', badge: 'bg-emerald-100 text-emerald-800' };
    }
  };

  const renderPriorityPill = (task, instanceDateStr) => {
    const isPastDue = isTaskPastDue(task);
    const isDueToday = !isPastDue && isTaskDueToday(task, instanceDateStr);
    const checkDate = instanceDateStr || task.date;
    const isPaused =
      task.status !== 'completed' &&
      (task.status === 'paused' || (task.pausedDates || []).includes(checkDate));
    const isActiveInProgress =
      task.status !== 'completed' &&
      !isPaused &&
      (task.status === 'in_progress' || (task.inProgressDates || []).includes(checkDate));
    const isPulsingNew = shouldPulseNewTask(task, currentUserName, userRole);

    return (
      <div className="flex items-center gap-1 flex-wrap">
        {isPulsingNew && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500 text-white shadow-2xs uppercase">
            ✨ New
          </span>
        )}
        {task.taskType === 'checkin' && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-cyan-100 text-cyan-900 border border-cyan-300 uppercase">
            🛎️ Check-In Prep
          </span>
        )}
        {(task.taskType === 'turnover' || (task.icalUnitId && task.taskType !== 'checkin')) && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-100 text-teal-900 border border-teal-300 uppercase">
            🛏️ Turnover{Array.isArray(task.workflowStages) && task.workflowStages.length > 1 ? ` (${(task.workflowStageIndex || 0) + 1}/${task.workflowStages.length})` : ''}
          </span>
        )}
        {isPaused && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-700 text-white shadow-2xs uppercase">
            ⏸️ Paused
          </span>
        )}
        {isActiveInProgress && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500 text-white shadow-2xs uppercase">
            ▶️ In Progress
          </span>
        )}
        {isPastDue ? (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-800 border border-red-200 animate-pulse uppercase">Overdue</span>
        ) : isDueToday ? (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 shadow-sm uppercase">Due Today</span>
        ) : (
          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${getPriorityStyle(task.priority).badge} uppercase`}>{task.priority}</span>
        )}
      </div>
    );
  };

  const visibleMembers = userRole === 'admin' 
    ? teamMembers.filter(m => activeEmployeeFilters.includes(m.name) && !hiddenMembers.includes(m.name))
    : teamMembers.filter(m => m.name === currentUserName);

  const visibleTasks = activeTasks.filter(t => {
    if (!t || !t.assignees) return false;
    
    if (hiddenCompanies.includes(t.company)) return false;

    if (hidePropertyTasksOnBoard && t.propertyName && String(t.propertyName).trim()) return false;

    const isAssigneeMatch = userRole === 'admin' 
      ? (t.assignees.length === 0 || t.assignees.some(a => activeEmployeeFilters.includes(a) && !hiddenMembers.includes(a)))
      : t.assignees.includes(currentUserName);

    const isCompanyMatch = activeCompanyFilters.includes(t.company);

    const isSearchMatch = !searchQuery.trim() || 
      (t.title && t.title.toLowerCase().includes(searchQuery.toLowerCase())) || 
      (t.desc && t.desc.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (t.assignees && t.assignees.some(a => a && a.toLowerCase().includes(searchQuery.toLowerCase())));

    return isAssigneeMatch && isCompanyMatch && isSearchMatch;
  });

  const backlogTasks = activeTasks.filter(t => !t.isLongTerm && (!t.assignees || t.assignees.length === 0) && t.status !== 'completed' && activeCompanyFilters.includes(t.company) && !hiddenCompanies.includes(t.company));
  
  const longTermTasks = visibleTasks.filter(t => t.isLongTerm && t.status !== 'completed' && (userRole === 'admin' || !isTaskPastDue(t)));

  const overdueTasks = visibleTasks.filter(t => isTaskPastDue(t));

  const searchResults = {
    tasks: activeTasks.filter(t => {
      const matchesSearch = searchQuery.trim() && !hiddenCompanies.includes(t.company) && (
        (t.title && t.title.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (t.desc && t.desc.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (t.comments && t.comments.some(c => c.toLowerCase().includes(searchQuery.toLowerCase())))
      );
      
      const hasPermission = userRole === 'admin' || (t.assignees && t.assignees.includes(currentUserName));
      return matchesSearch && hasPermission;
    }).map(t => ({
      ...t,
      isSearchCompleted: t.status === 'completed' || (t.completedDates && t.completedDates.length > 0)
    })).slice(0, 5),
    
    companies: masterCompanyList.filter(c => 
      searchQuery.trim() && !hiddenCompanies.includes(c) && c.toLowerCase().includes(searchQuery.toLowerCase())
    ),
    members: teamMembers.filter(m => 
      searchQuery.trim() && !hiddenMembers.includes(m.name) && (
        m.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        m.email.toLowerCase().includes(searchQuery.toLowerCase())
      )
    )
  };

  const hasSearchResults = searchResults.tasks.length > 0 || searchResults.companies.length > 0 || searchResults.members.length > 0;

  const viewTasks = currentView === 'day' 
    ? visibleTasks.filter(t => isTaskActiveOnDay(t, daysOfWeek[currentDate.getDay()], formatDateKey(currentDate)))
    : currentView === 'week'
    ? visibleTasks.filter(t => t.type === 'timed' && t.startHour !== null) 
    : [];

  gridStartHour = 6;
  gridEndHour = 20;

  viewTasks.forEach(t => {
    if (t.type === 'timed' && t.startHour !== null) {
      if (t.startHour < gridStartHour) gridStartHour = Math.floor(t.startHour);
      if (t.startHour + (t.duration || 1) > gridEndHour + 1) gridEndHour = Math.ceil(t.startHour + (t.duration || 1)) - 1;
    }
  });

  if (gridStartHour < 0) gridStartHour = 0;
  if (gridEndHour > 23) gridEndHour = 23;

  const dynamicTimeSlots = Array.from({ length: gridEndHour - gridStartHour + 1 }, (_, i) => gridStartHour + i);

  if (isAuthChecking) {
    return (
      <div className="min-h-screen bg-[#A9B1A6] flex items-center justify-center font-bold text-white tracking-widest uppercase">
        Restoring Session...
      </div>
    );
  }

  if (!session) {
    return <Auth />
  }

  if (isDbLoading) return <div className="min-h-screen bg-[#A9B1A6] flex items-center justify-center font-bold text-white tracking-widest uppercase">Initializing Cloud Architecture...</div>;

  return (
    <div className="min-h-screen bg-[#A9B1A6] p-4 sm:p-8 font-sans text-[#333333]">
      <div className="max-w-[95%] mx-auto bg-[#F4F3ED] p-6 rounded-lg shadow-sm min-h-[850px] flex flex-col relative">
        
        {/* TOP NAVIGATION & CONTROLS HEADER */}
        <Header 
          currentProfile={currentProfile} session={session} userRole={userRole} 
          searchRef={searchRef} searchQuery={searchQuery} isSearchFocused={isSearchFocused} 
          setIsSearchFocused={setIsSearchFocused} setSearchQuery={setSearchQuery} 
          hasSearchResults={hasSearchResults} searchResults={searchResults} 
          handleOpenModal={handleOpenModal} formatDateKey={formatDateKey} 
          setActiveCompanyFilters={setActiveCompanyFilters} setActiveEmployeeFilters={setActiveEmployeeFilters} 
          handleLogout={handleLogout} handlePrevDate={handlePrevDate} handleToday={handleToday} 
          handleNextDate={handleNextDate} getHeaderTitle={getHeaderTitle} 
          currentView={currentView} setCurrentView={setCurrentView} 
          isNotifOpen={isNotifOpen} setIsNotifOpen={setIsNotifOpen} 
          unreadNotifCount={unreadNotifCount} markAllNotifsRead={markAllNotifsRead} 
          notifications={notifications} handleNotificationClick={handleNotificationClick} 
          currentUserName={currentUserName} resetMemberForm={resetMemberForm} 
          setIsSettingsOpen={setIsSettingsOpen} handleOpenCreateView={handleOpenCreateView}
          onOpenSupplySheet={() => setIsSupplyModalOpen(true)}
          hideInventoryBtn={hideInventoryBtn}
          hideSupplyBtn={hideSupplyBtn}
          hideToolsBtn={hideToolsBtn}
        />

        {/* TEAM MEMBER & COMPANY FILTER BAR */}
        {currentView !== 'inventory' && currentView !== 'tools' && currentView !== 'turnover' && (
          <FilterBar 
            currentView={currentView}
            masterCompanyList={masterCompanyList}
            hiddenCompanies={hiddenCompanies}
            activeCompanyFilters={activeCompanyFilters}
            toggleCompanyFilter={toggleCompanyFilter}
            userRole={userRole}
            teamMembers={teamMembers}
            hiddenMembers={hiddenMembers}
            activeEmployeeFilters={activeEmployeeFilters}
            toggleEmployeeFilter={toggleEmployeeFilter}
            setActiveCompanyFilters={setActiveCompanyFilters}
            setActiveEmployeeFilters={setActiveEmployeeFilters}
          />
        )}

        {/* MERGE & 30-DAY TRASH ACTION BAR */}
        {currentView !== 'inventory' && currentView !== 'tools' && currentView !== 'turnover' && currentView !== 'create' && (
          <div className="flex items-center justify-end gap-2 mb-3">
            {userRole === 'admin' && (
              <button
                type="button"
                onClick={() => setIsMergeOpen(true)}
                className="px-3 py-1.5 text-xs font-bold bg-white hover:bg-gray-100 text-gray-800 border border-gray-300 rounded-lg shadow-2xs transition flex items-center gap-1.5"
              >
                <span>🔀</span>
                <span>Merge Tasks</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsTrashOpen(true)}
              className="px-3 py-1.5 text-xs font-bold bg-white hover:bg-gray-100 text-gray-800 border border-gray-300 rounded-lg shadow-2xs transition flex items-center gap-1.5"
            >
              <span>🗑️</span>
              <span>Trash ({trashedTasks.length})</span>
            </button>
          </div>
        )}

        {/* ADMIN-ONLY TODAY'S QUICK VIEW STRIP */}
        {userRole === 'admin' && currentView !== 'inventory' && currentView !== 'tools' && currentView !== 'turnover' && currentView !== 'create' && (() => {
          const todayStr = formatDateKey(new Date());
          const todayDayName = daysOfWeek[new Date().getDay()];
          const todaysTasks = visibleTasks.filter(t =>
            !(t.rescheduledDates && t.rescheduledDates[todayStr]) &&
            isTaskScheduledOnDay(t, todayDayName, todayStr)
          );
          const completedCount = todaysTasks.filter(t => isTaskCompletedOnDay(t, todayStr)).length;
          const pausedCount = todaysTasks.filter(t =>
            !isTaskCompletedOnDay(t, todayStr) &&
            (t.status === 'paused' || (t.pausedDates || []).includes(todayStr))
          ).length;
          const inProgressCount = todaysTasks.filter(t =>
            !isTaskCompletedOnDay(t, todayStr) &&
            t.status !== 'paused' &&
            !(t.pausedDates || []).includes(todayStr) &&
            (t.status === 'in_progress' || (t.inProgressDates || []).includes(todayStr))
          ).length;
          const untouchedCount = Math.max(0, todaysTasks.length - completedCount - pausedCount - inProgressCount);

          if (todaysTasks.length === 0) return null;

          return (
            <div className="bg-white border border-gray-200 rounded-lg px-4 py-2.5 mb-3 flex items-center justify-between flex-wrap gap-2 shadow-2xs">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-gray-500">📊 Today’s Quick View:</span>
                <span className="text-xs font-bold text-gray-900">{todaysTasks.length} Due Today</span>
              </div>
              <div className="flex items-center gap-2 text-xs font-bold flex-wrap">
                <span className="bg-emerald-100 text-emerald-900 px-2.5 py-0.5 rounded-full">
                  ✅ {completedCount} Completed
                </span>
                <span className="bg-amber-100 text-amber-900 px-2.5 py-0.5 rounded-full border border-amber-300">
                  ▶️ {inProgressCount} In Progress
                </span>
                <span className="bg-purple-100 text-purple-900 px-2.5 py-0.5 rounded-full border border-purple-300">
                  ⏸️ {pausedCount} Paused
                </span>
                <span className="bg-gray-100 text-gray-700 px-2.5 py-0.5 rounded-full">
                  ⬜ {untouchedCount} Not Started
                </span>
              </div>
            </div>
          );
        })()}

        {/* GLOBAL PENDING REQUESTS BANNER */}
        {currentView !== 'inventory' && currentView !== 'tools' && currentView !== 'turnover' && (() => {
          const managedCompanies = (companiesData || [])
            .filter(c => c.inventory_manager === currentUserName)
            .map(c => c.name);

          const myPendingRequests = (globalPendingRequests || [])
            .filter(r => managedCompanies.includes(r.company));

          if (myPendingRequests.length === 0) return null;

          return (
            <div 
              onClick={() => setCurrentView('inventory')}
              className="mb-4 bg-amber-50 border-2 border-amber-300 rounded-lg p-3 shadow-sm flex justify-between items-center cursor-pointer hover:bg-amber-100 transition animate-fade-in"
            >
              <div className="flex items-center gap-2">
                <span className="text-lg">📋</span>
                <h3 className="font-bold text-xs uppercase tracking-wider text-amber-950">
                  Action Required: {myPendingRequests.length} Pending Supply Request(s)
                </h3>
              </div>
              <span className="text-[11px] font-bold bg-[#5B7049] text-white px-3 py-1.5 rounded shadow-sm">
                Review in Inventory →
              </span>
            </div>
          );
        })()}

        {/* CONDITIONAL DASHBOARD TRAYS */}
        {currentView !== 'inventory' && currentView !== 'tools' && currentView !== 'turnover' && (
          <DashboardTrays 
            userRole={userRole}
            currentUserName={currentUserName}
            currentView={currentView}
            overdueTasks={overdueTasks}
            getMissedDate={getMissedDate}
            handleOpenModal={handleOpenModal}
            renderPriorityPill={renderPriorityPill}
            getMemberConfig={getMemberConfig}
            longTermTasks={longTermTasks}
            resizingTaskId={resizingTaskId}
            handleDragStart={handleDragStart}
            handleDragEnd={handleDragEnd}
            formatDateKey={formatDateKey}
            currentDate={currentDate}
            isTaskPastDue={isTaskPastDue}
            backlogTasks={backlogTasks}
            listScope={listScope}
          />
        )}

        {/* LIST & COMPLETED VIEWS */}
        {(currentView === 'list' || currentView === 'completed') && (
          <ListAndCompletedViews 
            currentView={currentView}
            listScope={listScope}
            setListScope={setListScope}
            getHeaderTitle={getHeaderTitle}
            currentDate={currentDate}
            getWeekStart={getWeekStart}
            daysOfWeek={daysOfWeek}
            formatDateKey={formatDateKey}
            masterCompanyList={masterCompanyList}
            activeCompanyFilters={activeCompanyFilters}
            hiddenCompanies={hiddenCompanies}
            visibleTasks={visibleTasks}
            isTaskActiveOnDay={isTaskActiveOnDay}
            isTaskCompletedOnDay={isTaskCompletedOnDay}
            backlogTasks={backlogTasks}
            userRole={userRole}
            currentUserName={currentUserName}
            handleDragStart={handleDragStart}
            handleDragEnd={handleDragEnd}
            handleOpenModal={handleOpenModal}
            getPriorityStyle={getPriorityStyle}
            isTaskPastDue={isTaskPastDue}
            isTaskDueToday={isTaskDueToday}
            renderPriorityPill={renderPriorityPill}
            getMemberConfig={getMemberConfig}
            hasLoadedFullHistory={hasLoadedFullHistory}
            isLoadingHistory={isLoadingHistory}
            onLoadOlderHistory={loadOlderTaskHistory}
          />
        )}

        {/* DAY VIEW */}
        {currentView === 'day' && (
          <DayView 
            visibleMembers={visibleMembers}
            formatDateKey={formatDateKey}
            currentDate={currentDate}
            visibleTasks={visibleTasks}
            isTaskActiveOnDay={isTaskActiveOnDay}
            daysOfWeek={daysOfWeek}
            handleDropSlot={handleDropSlot}
            userRole={userRole}
            currentUserName={currentUserName}
            resizingTaskId={resizingTaskId}
            handleDragStart={handleDragStart}
            handleDragEnd={handleDragEnd}
            handleOpenModal={handleOpenModal}
            dynamicTimeSlots={dynamicTimeSlots}
            minuteSubSlots={minuteSubSlots}
            handleSubSlotDragOver={handleSubSlotDragOver}
            decimalToTimeString={decimalToTimeString}
            draggedTaskObj={draggedTaskObj}
            hoverSlot={hoverSlot}
            formatTimeLabel={formatTimeLabel}
            computeDynamicLayouts={computeDynamicLayouts}
            isTaskPastDue={isTaskPastDue}
            handleResizeStart={handleResizeStart}
            gridStartHour={gridStartHour}
          />
        )}

        {/* WEEK VIEW */}
        {currentView === 'week' && (
          <WeekView 
            daysOfWeek={daysOfWeek}
            getWeekStart={getWeekStart}
            currentDate={currentDate}
            formatDateKey={formatDateKey}
            visibleTasks={visibleTasks}
            isTaskActiveOnDay={isTaskActiveOnDay}
            handleDropSlot={handleDropSlot}
            getMemberConfig={getMemberConfig}
            userRole={userRole}
            currentUserName={currentUserName}
            resizingTaskId={resizingTaskId}
            handleDragStart={handleDragStart}
            handleDragEnd={handleDragEnd}
            handleOpenModal={handleOpenModal}
            isTaskPastDue={isTaskPastDue}
            dynamicTimeSlots={dynamicTimeSlots}
            computeDynamicLayouts={computeDynamicLayouts}
            minuteSubSlots={minuteSubSlots}
            handleSubSlotDragOver={handleSubSlotDragOver}
            decimalToTimeString={decimalToTimeString}
            draggedTaskObj={draggedTaskObj}
            hoverSlot={hoverSlot}
            gridStartHour={gridStartHour}
            formatTimeLabel={formatTimeLabel}
            handleResizeStart={handleResizeStart}
          />
        )}

        {/* MONTH VIEW */}
        {currentView === 'month' && (
          <MonthView 
            daysOfWeek={daysOfWeek}
            currentDate={currentDate}
            formatDateKey={formatDateKey}
            visibleTasks={visibleTasks}
            isTaskActiveOnDay={isTaskActiveOnDay}
            isTaskCompletedOnDay={isTaskCompletedOnDay}
            handleDragOver={handleDragOver}
            handleDropSlot={handleDropSlot}
            getMemberConfig={getMemberConfig}
            userRole={userRole}
            currentUserName={currentUserName}
            resizingTaskId={resizingTaskId}
            handleDragStart={handleDragStart}
            handleDragEnd={handleDragEnd}
            handleOpenModal={handleOpenModal}
            isTaskPastDue={isTaskPastDue}
          />
        )}

        {/* INVENTORY VIEW */}
        {currentView === 'inventory' && (
          <InventoryDashboard 
            companiesData={companiesData} 
            currentProfile={currentProfile}
            userRole={userRole} 
            dispatchNotification={dispatchNotification}
            onRequestsUpdated={fetchGlobalRequests}
          />
        )}

        {/* PROPERTIES / TURNOVER VIEW */}
        {currentView === 'turnover' && (
          <TurnoverView
            activeTasks={activeTasks}
            userRole={userRole}
            currentUserName={currentUserName}
            handleOpenModal={handleOpenModal}
            renderPriorityPill={renderPriorityPill}
            getMemberConfig={getMemberConfig}
            isTaskPastDue={isTaskPastDue}
            formatDateKey={formatDateKey}
            currentDate={currentDate}
            hidePropertyTasksOnBoard={hidePropertyTasksOnBoard}
            setHidePropertyTasksOnBoard={setHidePropertyTasksOnBoard}
          />
        )}

        {/* TOOLS HUB VIEW */}
        {currentView === 'tools' && (
          <ToolsHub
            userRole={userRole}
            currentProfile={currentProfile}
            currentUserName={currentUserName}
            teamMembers={teamMembers}
            masterCompanyList={masterCompanyList}
            companiesData={companiesData}
            setTasks={setTasks}
            dispatchNotification={dispatchNotification}
            formatDateKey={formatDateKey}
          />
        )}

        {/* TASK BUILDER VIEW */}
        {currentView === 'create' && (
          <TaskBuilder 
            userRole={userRole}
            taskAttachments={taskAttachments}
            setTaskAttachments={setTaskAttachments}
            setCurrentView={setCurrentView} previousView={previousView} taskTitle={taskTitle} 
            setTaskTitle={setTaskTitle} taskDesc={taskDesc} setTaskDesc={setTaskDesc} 
            taskCompany={taskCompany} setTaskCompany={setTaskCompany} masterCompanyList={masterCompanyList} 
            taskPriority={taskPriority} setTaskPriority={setTaskPriority} taskDate={taskDate} 
            setTaskDate={setTaskDate} hasSpecificTime={hasSpecificTime} setHasSpecificTime={setHasSpecificTime} 
            startTime={startTime} setStartTime={setStartTime} endTime={endTime} setEndTime={setEndTime} 
            isLongTerm={isLongTerm} setIsLongTerm={setIsLongTerm} teamMembers={teamMembers} 
            selectedAssignees={selectedAssignees} handleAddAssignee={handleAddAssignee} 
            handleRemoveAssignee={handleRemoveAssignee} recurrenceType={recurrenceType} 
            setRecurrenceType={setRecurrenceType} activeDays={activeDays} toggleDay={toggleDay} 
            cadenceDays={cadenceDays} setCadenceDays={setCadenceDays} chainedSteps={chainedSteps} 
            handleAddChainedStep={handleAddChainedStep} handleUpdateChainedStep={handleUpdateChainedStep} 
            handleRemoveChainedStep={handleRemoveChainedStep} requiresPhoto={requiresPhoto} 
            setRequiresPhoto={setRequiresPhoto} requiresComment={requiresComment} 
            setRequiresComment={setRequiresComment} allowAssigneeDeadlineChange={allowAssigneeDeadlineChange} 
            setAllowAssigneeDeadlineChange={setAllowAssigneeDeadlineChange} notifyOnComplete={notifyOnComplete} 
            setNotifyOnComplete={setNotifyOnComplete} notifyOnComment={notifyOnComment} 
            setNotifyOnComment={setNotifyOnComment} notifyOnDeadlineChange={notifyOnDeadlineChange} 
            setNotifyOnDeadlineChange={setNotifyOnDeadlineChange} notifyOnTaskCreated={notifyOnTaskCreated} 
            setNotifyOnTaskCreated={setNotifyOnTaskCreated} handleDeployTask={handleDeployTask}
            requireChecklist={requireChecklist} setRequireChecklist={setRequireChecklist} 
            checklist={checklist} setChecklist={setChecklist} handleAddChecklistItem={handleAddChecklistItem} 
            handleUpdateChecklistItem={handleUpdateChecklistItem} handleRemoveChecklistItem={handleRemoveChecklistItem}
            propertyName={propertyName} setPropertyName={setPropertyName}
            unitName={unitName} setUnitName={setUnitName}
            requireAiQc={requireAiQc} setRequireAiQc={setRequireAiQc}
          />
        )}

        {/* TASK INSPECTOR MODAL */}
        <TaskInspectorModal 
          selectedTask={selectedTask} setSelectedTask={setSelectedTask} selectedInstanceDate={selectedInstanceDate}
          isCurrentInstanceCompleted={isCurrentInstanceCompleted} userRole={userRole} currentUserName={currentUserName}
          teamMembers={teamMembers} masterCompanyList={masterCompanyList} isEditing={isEditing} setIsEditing={setIsEditing}
          taskTitle={taskTitle} setTaskTitle={setTaskTitle} taskDesc={taskDesc} setTaskDesc={setTaskDesc} taskCompany={taskCompany}
          setTaskCompany={setTaskCompany} taskPriority={taskPriority} setTaskPriority={setTaskPriority} taskDate={taskDate}
          setTaskDate={setTaskDate} hasSpecificTime={hasSpecificTime} setHasSpecificTime={setHasSpecificTime} startTime={startTime}
          setStartTime={setStartTime} endTime={endTime} setEndTime={setEndTime} isLongTerm={isLongTerm} setIsLongTerm={setIsLongTerm}
          selectedAssignees={selectedAssignees} handleAddAssignee={handleAddAssignee} handleRemoveAssignee={handleRemoveAssignee}
          recurrenceType={recurrenceType} setRecurrenceType={setRecurrenceType} activeDays={activeDays} toggleDay={toggleDay}
          cadenceDays={cadenceDays} setCadenceDays={setCadenceDays} chainedSteps={chainedSteps} handleAddChainedStep={handleAddChainedStep}
          handleUpdateChainedStep={handleUpdateChainedStep} handleRemoveChainedStep={handleRemoveChainedStep} requiresPhoto={requiresPhoto}
          setRequiresPhoto={setRequiresPhoto} requiresComment={requiresComment} setRequiresComment={setRequiresComment}
          allowAssigneeDeadlineChange={allowAssigneeDeadlineChange} setAllowAssigneeDeadlineChange={setAllowAssigneeDeadlineChange}
          notifyOnComplete={notifyOnComplete} setNotifyOnComplete={setNotifyOnComplete} notifyOnComment={notifyOnComment}
          setNotifyOnComment={setNotifyOnComment} notifyOnDeadlineChange={notifyOnDeadlineChange} setNotifyOnDeadlineChange={setNotifyOnDeadlineChange}
          notifyOnTaskCreated={notifyOnTaskCreated} setNotifyOnTaskCreated={setNotifyOnTaskCreated} openCommentInput={openCommentInput}
          setExecutionComment={setExecutionComment} handlePostOpenComment={handlePostOpenComment} isDraggingFile={isDraggingFile}
          setIsDraggingFile={setIsDraggingFile} handleFileUpload={handleFileUpload} additionalNote={additionalNote} setAdditionalNote={setAdditionalNote}
          handleAppendNote={handleAppendNote} handleSaveChanges={handleSaveChanges} handleDeleteTask={handleDeleteTask} handleReopenTask={handleReopenTask}
          handleInitiateCompletion={handleInitiateCompletion} handleOpenModal={handleOpenModal} isTaskPastDue={isTaskPastDue}
          getCurrentTimestamp={getCurrentTimestamp} tasks={activeTasks} setTasks={setTasks} dispatchNotification={dispatchNotification} renderComment={renderComment}
          requireChecklist={requireChecklist} setRequireChecklist={setRequireChecklist} checklist={checklist} 
          handleAddChecklistItem={handleAddChecklistItem} handleUpdateChecklistItem={handleUpdateChecklistItem} 
          handleRemoveChecklistItem={handleRemoveChecklistItem} handleToggleChecklistItem={handleToggleChecklistItem}
          checklistException={checklistException} setChecklistException={setChecklistException}
          propertyName={propertyName} setPropertyName={setPropertyName}
          unitName={unitName} setUnitName={setUnitName}
          requireAiQc={requireAiQc} setRequireAiQc={setRequireAiQc}
        />

        <CompletionModal 
          completionPrompt={completionPrompt}
          setCompletionPrompt={setCompletionPrompt}
          selectedTask={selectedTask}
          executeCompletion={executeCompletion}
          teamMembers={teamMembers}
        />

        <RescheduleModal 
          reschedulePrompt={reschedulePrompt}
          setReschedulePrompt={setReschedulePrompt}
          applyTaskMove={applyTaskMove}
        />

        <SettingsModal 
          isSettingsOpen={isSettingsOpen}
          setIsSettingsOpen={setIsSettingsOpen}
          userRole={userRole}
          currentUserName={currentUserName}
          hiddenCompanies={hiddenCompanies}
          setHiddenCompanies={setHiddenCompanies}
          masterCompanyList={masterCompanyList}
          hiddenMembers={hiddenMembers}
          setHiddenMembers={setHiddenMembers}
          teamMembers={teamMembers}
          setTeamMembers={setTeamMembers}
          resetMemberForm={resetMemberForm}
          handleOpenEditMember={handleOpenEditMember}
          editingMemberId={editingMemberId}
          memberName={memberName}
          setMemberName={setMemberName}
          memberEmail={memberEmail}
          setMemberEmail={setMemberEmail}
          memberPassword={memberPassword}
          setMemberPassword={setMemberPassword}
          memberSlackId={memberSlackId}
          setMemberSlackId={setMemberSlackId}
          showPassword={showPassword}
          setShowPassword={setShowPassword}
          memberRole={memberRole}
          setMemberRole={setMemberRole}
          memberColor={memberColor}
          setMemberColor={setMemberColor}
          handleDeleteMember={handleDeleteMember}
          newCompanyInput={newCompanyInput}
          setNewCompanyInput={setNewCompanyInput}
          handleAddCompany={handleAddCompany}
          editingCompany={editingCompany}
          editingCompanyInput={editingCompanyInput}
          setEditingCompanyInput={setEditingCompanyInput}
          handleRenameCompany={handleRenameCompany}
          setEditingCompany={setEditingCompany}
          handleDeleteCompany={handleDeleteCompany}
          formatDateKey={formatDateKey}
          currentDate={currentDate}
          companiesData={companiesData}
          setCompaniesData={setCompaniesData}
          hideInventoryBtn={hideInventoryBtn}
          setHideInventoryBtn={setHideInventoryBtn}
          hideSupplyBtn={hideSupplyBtn}
          setHideSupplyBtn={setHideSupplyBtn}
          hideToolsBtn={hideToolsBtn}
          setHideToolsBtn={setHideToolsBtn}
        />

        {/* GLOBAL SUPPLY REQUEST MODAL */}
        <SupplyRequestModal 
          isOpen={isSupplyModalOpen}
          onClose={() => setIsSupplyModalOpen(false)}
          inventory={allInventory}
          activeCompanies={companiesData.filter(c => c.inventory_enabled).map(c => c.name)}
          currentProfile={currentProfile}
          onSubmitted={() => {}}
          dispatchNotification={dispatchNotification}
        />

        {/* 30-DAY RECOVERY TRASH BIN MODAL */}
        <TrashBinModal
          isOpen={isTrashOpen}
          onClose={() => setIsTrashOpen(false)}
          trashedTasks={trashedTasks}
          isAdmin={userRole === 'admin'}
          onRestoreTask={handleRestoreTask}
          onPermanentDeleteTask={handlePermanentDeleteTask}
          onEmptyExpiredTrash={handleEmptyExpiredTrash}
        />

        {/* ADMIN MERGE TASKS MODAL */}
        {userRole === 'admin' && (
          <MergeTasksModal
            isOpen={isMergeOpen}
            onClose={() => setIsMergeOpen(false)}
            activeTasks={activeTasks}
            onConfirmMerge={handleConfirmMergeTasks}
          />
        )}

      </div>
    </div>
  );
}
