// src/components/TaskBuilder.tsx
// @ts-nocheck
import React, { useState, useEffect, useRef } from 'react';
import { formatDateKey, daysOfWeek, timeToDecimal, formatTimeLabel, compressImage } from '../utils';
import { supabase } from '../supabaseClient';

export default function TaskBuilder({
  userRole,
  taskAttachments = [],
  setTaskAttachments,
  setCurrentView, previousView, taskTitle, setTaskTitle, taskDesc, setTaskDesc, 
  taskCompany, setTaskCompany, masterCompanyList, taskPriority, setTaskPriority, 
  taskDate, setTaskDate, hasSpecificTime, setHasSpecificTime, startTime, setStartTime, 
  endTime, setEndTime, isLongTerm, setIsLongTerm, teamMembers, selectedAssignees, 
  handleAddAssignee, handleRemoveAssignee, recurrenceType, setRecurrenceType, 
  activeDays, toggleDay, cadenceDays, setCadenceDays, chainedSteps, handleAddChainedStep, 
  handleUpdateChainedStep, handleRemoveChainedStep, requiresPhoto, setRequiresPhoto, 
  requiresComment, setRequiresComment, allowAssigneeDeadlineChange, setAllowAssigneeDeadlineChange, 
  notifyOnComplete, setNotifyOnComplete, notifyOnComment, setNotifyOnComment, 
  notifyOnDeadlineChange, setNotifyOnDeadlineChange, notifyOnTaskCreated, 
  setNotifyOnTaskCreated, handleDeployTask,
  requireChecklist, setRequireChecklist, checklist, setChecklist, handleAddChecklistItem, 
  handleUpdateChecklistItem, handleRemoveChecklistItem,
  propertyName, setPropertyName, unitName, setUnitName, requireAiQc, setRequireAiQc
}) {
  const isAdmin = String(userRole || '').toLowerCase().trim() === 'admin';

  const [templates, setTemplates] = useState([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [isUpdatingTemplate, setIsUpdatingTemplate] = useState(false);
  const [properties, setProperties] = useState([]);
  const [propertyUnits, setPropertyUnits] = useState([]);

  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const fileInputRef = useRef(null);

  const formatUnitTags = (u) => {
    const tags = Array.isArray(u.blueprints) && u.blueprints.length > 0
      ? u.blueprints
      : (u.blueprint ? [u.blueprint] : []);
    return tags.length > 0 ? ` (${tags.join(', ')})` : '';
  };

  const fetchTemplates = async () => {
    try {
      const { data, error } = await supabase
        .from('task_templates')
        .select('*')
        .order('name');
      if (!error && data) {
        setTemplates(data);
      }
    } catch (err) {
      console.error('Failed to load templates:', err);
    }
  };

  const fetchPropertiesAndUnits = async () => {
    const [{ data: propsData }, { data: unitsData }] = await Promise.all([
      supabase.from('properties').select('*').eq('active', true).order('name'),
      supabase.from('property_units').select('*').eq('active', true).order('unit_name')
    ]);
    if (propsData) setProperties(propsData);
    if (unitsData) setPropertyUnits(unitsData);
  };

  useEffect(() => {
    fetchPropertiesAndUnits();
    if (isAdmin) {
      fetchTemplates();
    } else {
      // Enforce employee constraints & default all admin notifications ON
      if (typeof setRecurrenceType === 'function') setRecurrenceType('once');
      if (typeof setIsLongTerm === 'function') setIsLongTerm(false);
      if (typeof setRequiresPhoto === 'function') setRequiresPhoto(false);
      if (typeof setRequireAiQc === 'function') setRequireAiQc(false);
      if (typeof setRequiresComment === 'function') setRequiresComment(false);
      if (typeof setNotifyOnComplete === 'function') setNotifyOnComplete(true);
      if (typeof setNotifyOnComment === 'function') setNotifyOnComment(true);
      if (typeof setNotifyOnDeadlineChange === 'function') setNotifyOnDeadlineChange(true);
      if (typeof setNotifyOnTaskCreated === 'function') setNotifyOnTaskCreated(true);
    }
  }, [isAdmin]);

  const handleUploadBuilderFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    setIsUploadingFile(true);
    try {
      const uploadedItems = [];
      for (let rawFile of files) {
        const isImage = rawFile.type.startsWith('image/');
        let fileToUpload = rawFile;

        if (isImage) {
          fileToUpload = await compressImage(rawFile, 1280, 1280, 0.7);
        }

        const fileExt = (fileToUpload.name || rawFile.name).split('.').pop() || 'jpg';
        const fileName = `builder-${Date.now()}-${Math.random().toString(36).substring(2, 6)}.${fileExt}`;

        const { error: uploadErr } = await supabase.storage
          .from('task-proofs')
          .upload(fileName, fileToUpload);

        if (uploadErr) {
          alert(`Upload failed for ${rawFile.name}: ${uploadErr.message}`);
          continue;
        }

        const { data: { publicUrl } } = supabase.storage
          .from('task-proofs')
          .getPublicUrl(fileName);

        uploadedItems.push({
          name: rawFile.name,
          url: publicUrl,
          isImage
        });
      }

      if (uploadedItems.length > 0 && typeof setTaskAttachments === 'function') {
        setTaskAttachments(prev => [...(prev || []), ...uploadedItems]);
      }
    } finally {
      setIsUploadingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemoveBuilderAttachment = (idxToRemove) => {
    if (typeof setTaskAttachments === 'function') {
      setTaskAttachments(prev => (prev || []).filter((_, idx) => idx !== idxToRemove));
    }
  };

  const handlePropertySelection = (selectedPropName) => {
    if (typeof setPropertyName === 'function') setPropertyName(selectedPropName);
    const matchingUnits = propertyUnits.filter(u => u.property_name === selectedPropName);
    if (matchingUnits.length === 1 && typeof setUnitName === 'function') {
      setUnitName(matchingUnits[0].unit_name);
    } else if (typeof setUnitName === 'function') {
      setUnitName('');
    }
  };

  const handleApplyTemplate = async (templateId) => {
    try {
      const { data: freshTmpl, error } = await supabase
        .from('task_templates')
        .select('*')
        .eq('id', templateId)
        .single();

      const tmpl = (!error && freshTmpl) ? freshTmpl : templates.find(t => String(t.id) === String(templateId));
      if (!tmpl) return;

      if (typeof setTaskTitle === 'function') setTaskTitle(tmpl.title || '');
      if (tmpl.description !== undefined && typeof setTaskDesc === 'function') setTaskDesc(tmpl.description || '');
      if (tmpl.company !== undefined && typeof setTaskCompany === 'function') setTaskCompany(tmpl.company || '');
      if (tmpl.priority !== undefined && typeof setTaskPriority === 'function') setTaskPriority(tmpl.priority || 'Standard');
      if (tmpl.type !== undefined && typeof setHasSpecificTime === 'function') setHasSpecificTime(tmpl.type === 'timed');
      if (tmpl.start_time && typeof setStartTime === 'function') setStartTime(tmpl.start_time.substring(0, 5));
      if (tmpl.end_time && typeof setEndTime === 'function') setEndTime(tmpl.end_time.substring(0, 5));
      if (tmpl.requires_photo !== undefined && typeof setRequiresPhoto === 'function') setRequiresPhoto(Boolean(tmpl.requires_photo));
      if (tmpl.requires_comment !== undefined && typeof setRequiresComment === 'function') setRequiresComment(Boolean(tmpl.requires_comment));
      if (tmpl.allow_deadline_change !== undefined && typeof setAllowAssigneeDeadlineChange === 'function') setAllowAssigneeDeadlineChange(Boolean(tmpl.allow_deadline_change));
      if (tmpl.recurrence_type && typeof setRecurrenceType === 'function') setRecurrenceType(tmpl.recurrence_type);
      if (tmpl.cadence_days && typeof setCadenceDays === 'function') setCadenceDays(Number(tmpl.cadence_days) || 7);
      if (tmpl.notify_on_complete !== undefined && typeof setNotifyOnComplete === 'function') setNotifyOnComplete(Boolean(tmpl.notify_on_complete));
      if (tmpl.notify_on_comment !== undefined && typeof setNotifyOnComment === 'function') setNotifyOnComment(Boolean(tmpl.notify_on_comment));
      if (tmpl.notify_on_deadline_change !== undefined && typeof setNotifyOnDeadlineChange === 'function') setNotifyOnDeadlineChange(Boolean(tmpl.notify_on_deadline_change));
      if (tmpl.notify_on_task_created !== undefined && typeof setNotifyOnTaskCreated === 'function') setNotifyOnTaskCreated(Boolean(tmpl.notify_on_task_created));

      if (Array.isArray(tmpl.assignees) && typeof handleAddAssignee === 'function' && typeof handleRemoveAssignee === 'function') {
        (selectedAssignees || []).forEach(a => handleRemoveAssignee(a));
        tmpl.assignees.forEach(a => handleAddAssignee(a));
      }

      if (Array.isArray(tmpl.active_days) && typeof toggleDay === 'function') {
        const targetDays = tmpl.active_days;
        const currentActive = Array.isArray(activeDays) ? activeDays : [];
        daysOfWeek.forEach(day => {
          const isCurrentlyActive = currentActive.includes(day);
          const shouldBeActive = targetDays.includes(day);
          if (isCurrentlyActive !== shouldBeActive) {
            toggleDay(day);
          }
        });
      }

      let parsedChecklist = [];
      if (tmpl.checklist !== undefined && tmpl.checklist !== null) {
        let raw = tmpl.checklist;
        while (typeof raw === 'string') {
          try {
            raw = JSON.parse(raw);
          } catch (e) {
            break;
          }
        }
        if (Array.isArray(raw)) {
          parsedChecklist = raw.map(item => {
            if (typeof item === 'string') {
              return { id: crypto.randomUUID(), text: item, completedDates: [] };
            }
            return {
              id: item.id || crypto.randomUUID(),
              text: String(item.text || item.label || ''),
              completedDates: []
            };
          }).filter(i => i.text.trim() !== '');
        }
      }

      if (typeof setRequireChecklist === 'function') {
        setRequireChecklist(parsedChecklist.length > 0 || Boolean(tmpl.require_checklist));
      }

      if (typeof setChecklist === 'function') {
        setChecklist(parsedChecklist);
      }
    } catch (err) {
      console.error('Error applying template:', err);
    }
  };

  const buildTemplateFields = (cleanName) => {
    const startDec = timeToDecimal ? timeToDecimal(startTime) : null;
    const endDec = timeToDecimal ? timeToDecimal(endTime) : null;
    const dur = (startDec !== null && endDec !== null) ? Math.max(0.5, endDec - startDec) : null;

    const validChecklist = (checklist || [])
      .filter(i => i && i.text && String(i.text).trim() !== '')
      .map(i => ({
        id: i.id || crypto.randomUUID(),
        text: String(i.text).trim(),
        completedDates: []
      }));

    return {
      payload: {
        name: cleanName,
        title: (taskTitle || '').trim(),
        description: taskDesc,
        company: taskCompany,
        assignees: Array.isArray(selectedAssignees) ? selectedAssignees : [],
        priority: taskPriority,
        type: hasSpecificTime ? 'timed' : 'flexible',
        start_time: hasSpecificTime ? startTime : null,
        end_time: hasSpecificTime ? endTime : null,
        start_hour: hasSpecificTime ? startDec : null,
        duration: hasSpecificTime ? dur : null,
        time_label: hasSpecificTime ? (formatTimeLabel ? formatTimeLabel(startTime, endTime) : `${startTime} - ${endTime}`) : 'All-Day',
        requires_photo: Boolean(requiresPhoto),
        requires_comment: Boolean(requiresComment),
        require_checklist: Boolean(requireChecklist || validChecklist.length > 0),
        checklist: validChecklist,
        allow_deadline_change: Boolean(allowAssigneeDeadlineChange),
        recurrence_type: recurrenceType,
        active_days: activeDays,
        cadence_days: Number(cadenceDays) || 7,
        chained_steps: (chainedSteps || []).filter(s => s.title && s.title.trim() !== ''),
        notify_on_complete: Boolean(notifyOnComplete),
        notify_on_comment: Boolean(notifyOnComment),
        notify_on_deadline_change: Boolean(notifyOnDeadlineChange),
        notify_on_task_created: Boolean(notifyOnTaskCreated)
      },
      checklistCount: validChecklist.length
    };
  };

  const handleSaveAsTemplate = async () => {
    const templateName = window.prompt(
      'Enter a NEW Template Name (e.g., "Turnover Clean", "Clean QC", "Room Ready"):\n\n(Note: Task Title can be left blank if it will be filled in automatically by iCal sync.)',
      taskTitle.trim()
    );
    if (!templateName || !templateName.trim()) {
      return alert('A Template Name is required to save a template.');
    }

    const { payload, checklistCount } = buildTemplateFields(templateName.trim());
    const newTemplate = {
      id: `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      ...payload
    };

    const { error } = await supabase.from('task_templates').insert(newTemplate);
    if (error) {
      alert(`Error saving template: ${error.message}`);
    } else {
      await fetchTemplates();
      setSelectedTemplateId(newTemplate.id);
      alert(`New template "${templateName.trim()}" saved with ${checklistCount} checklist item(s)!`);
    }
  };

  const handleUpdateCurrentTemplate = async () => {
    if (!selectedTemplateId) return;
    const currentTmpl = templates.find(t => String(t.id) === String(selectedTemplateId));
    const currentLabel = (currentTmpl?.name || currentTmpl?.title || '').trim();

    const confirmedName = window.prompt(
      'Update this existing template in place (preserves all linked property units & workflow stages).\n\nConfirm or edit the Template Name:',
      currentLabel
    );
    if (!confirmedName || !confirmedName.trim()) return;

    const cleanName = confirmedName.trim();
    const { payload, checklistCount } = buildTemplateFields(cleanName);

    setIsUpdatingTemplate(true);
    try {
      const { error } = await supabase
        .from('task_templates')
        .update(payload)
        .eq('id', selectedTemplateId);

      if (error) {
        alert(`Error updating template: ${error.message}`);
        return;
      }

      if (cleanName !== currentLabel) {
        await Promise.all([
          supabase
            .from('property_units')
            .update({ default_template_title: cleanName })
            .eq('default_template_id', String(selectedTemplateId)),
          supabase
            .from('property_units')
            .update({ checkin_template_title: cleanName })
            .eq('checkin_template_id', String(selectedTemplateId))
        ]);
      }

      await fetchTemplates();
      alert(`✓ Template "${cleanName}" updated in place (${checklistCount} checklist item(s))!`);
    } finally {
      setIsUpdatingTemplate(false);
    }
  };

  const handleDeleteTemplate = async (templateId) => {
    const tmpl = templates.find(t => String(t.id) === String(templateId));
    if (!tmpl) return;
    if (!window.confirm(`Are you sure you want to delete the "${tmpl.name || tmpl.title}" template?`)) return;

    const { error } = await supabase.from('task_templates').delete().eq('id', templateId);
    if (error) {
      alert(`Error deleting template: ${error.message}`);
    } else {
      setTemplates(prev => prev.filter(t => String(t.id) !== String(templateId)));
      setSelectedTemplateId('');
    }
  };

  const filteredUnitsForSelectedProp = propertyUnits.filter(u => u.property_name === propertyName);

  const handleValidateAndDeploy = () => {
    if (!taskTitle || !taskTitle.trim()) {
      return alert('Please provide a task title before deploying a task.');
    }
    if (isAdmin && requireAiQc && (!propertyName || !unitName)) {
      return alert('Please select both a Property and a Unit/Room for AI Photo QC verification.');
    }
    handleDeployTask();
  };

  return (
    <div className="flex flex-col h-full animate-fade-in">
      <div className="flex justify-between items-center mb-6 border-b border-gray-300 pb-4">
        <div className="flex items-center gap-4">
          <h1 className="text-3xl font-serif font-bold">
            {isAdmin ? 'Task Builder' : 'Employee Task Builder'}
          </h1>
          {isAdmin && (
            <div className="flex items-center gap-2">
              <select
                value={selectedTemplateId}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedTemplateId(val);
                  if (val) handleApplyTemplate(val);
                }}
                className="px-3 py-1.5 text-xs font-semibold bg-white border border-gray-300 rounded shadow-xs hover:border-gray-400 focus:outline-none"
              >
                <option value="">⚡ Load Template...</option>
                {templates.map(tmpl => (
                  <option key={tmpl.id} value={tmpl.id}>{tmpl.name || tmpl.title}</option>
                ))}
              </select>
              {selectedTemplateId && (
                <button
                  type="button"
                  onClick={() => handleDeleteTemplate(selectedTemplateId)}
                  title="Delete this template"
                  className="text-xs text-red-500 hover:text-red-700 font-bold px-2 py-1 rounded hover:bg-red-50 border border-transparent hover:border-red-200 transition"
                >
                  🗑️
                </button>
              )}
            </div>
          )}
        </div>
        <button
          disabled={isUploadingFile}
          onClick={() => setCurrentView(previousView === 'create' ? 'list' : previousView)}
          className="text-gray-500 hover:text-gray-800 font-semibold text-sm disabled:opacity-50"
        >
          ✕ Cancel
        </button>
      </div>

      <div className="flex flex-col lg:flex-row gap-8 h-full">
        {/* LEFT COLUMN: CORE TASK DETAILS & ATTACHMENTS */}
        <div className="w-full lg:w-1/2 flex flex-col gap-5 lg:border-r border-gray-300 lg:pr-8">
          <div>
            <label className="block text-sm font-bold text-gray-700 mb-1">
              Task Title{' '}
              {isAdmin && (
                <span className="text-[11px] font-normal text-gray-500">
                  (Required to deploy; optional when saving a template)
                </span>
              )}
            </label>
            <input
              type="text"
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              placeholder={isAdmin ? 'e.g., Service Espresso Machine (or leave blank for iCal templates)' : 'e.g., Restock lobby coffee station'}
              className="w-full px-4 py-2 rounded border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#A9B1A6]"
            />
          </div>
          
          <div>
            <label className="block text-sm font-bold text-gray-700 mb-1">Description</label>
            <textarea
              rows={3}
              value={taskDesc}
              onChange={(e) => setTaskDesc(e.target.value)}
              placeholder="Add instructions for this task..."
              className="w-full px-4 py-2 rounded border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#A9B1A6]"
            ></textarea>
          </div>

          <div className="flex gap-4">
            <div className="w-1/2">
              <label className="block text-sm font-bold text-gray-700 mb-1">Assigned to</label>
              <select value="" onChange={(e) => { if (e.target.value) handleAddAssignee(e.target.value); }} className="w-full px-4 py-2 rounded border border-gray-300 bg-white mb-2 text-sm focus:outline-none">
                <option value="">{teamMembers.filter(m => !selectedAssignees.includes(m.name)).length > 0 ? 'Select team member...' : 'All members assigned'}</option>
                {teamMembers.filter(m => !selectedAssignees.includes(m.name)).map(m => <option key={m.id} value={m.name}>{m.name}</option>)}
              </select>
              <div className="flex flex-wrap gap-2">
                {selectedAssignees.map(name => (
                  <span key={name} className="bg-[#A9B1A6]/20 text-[#333333] text-xs px-2.5 py-1 rounded-md flex items-center gap-1.5 font-bold border border-[#A9B1A6]/30">
                    {name} <button onClick={() => handleRemoveAssignee(name)} className="text-red-600 hover:text-red-800 ml-1">✕</button>
                  </span>
                ))}
              </div>
            </div>

            <div className="w-1/2 flex flex-col gap-2">
              <label className="block text-sm font-bold text-gray-700">Deadline Settings</label>
              <input type="date" value={taskDate} onChange={(e) => setTaskDate(e.target.value)} className="w-full px-3 py-1.5 rounded border border-gray-300 bg-white text-sm" />
              
              <div className="flex items-center gap-2 mt-1">
                <input type="checkbox" id="timeToggle" checked={hasSpecificTime} onChange={(e) => setHasSpecificTime(e.target.checked)} className="accent-[#A9B1A6] w-4 h-4 cursor-pointer" />
                <label htmlFor="timeToggle" className="text-xs text-gray-600 cursor-pointer select-none">Set start & stop time</label>
              </div>

              {hasSpecificTime && (
                <div className="flex gap-2 items-center">
                  <div className="w-1/2">
                    <span className="text-[10px] text-gray-500 block font-bold">Start:</span>
                    <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="w-full p-1.5 border rounded text-xs bg-white focus:outline-none" />
                  </div>
                  <div className="w-1/2">
                    <span className="text-[10px] text-gray-500 block font-bold">Stop:</span>
                    <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="w-full p-1.5 border rounded text-xs bg-white focus:outline-none" />
                  </div>
                </div>
              )}
              
              {isAdmin && (
                <div className="mt-3 pt-3 border-t border-gray-200">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input 
                      type="checkbox" 
                      checked={isLongTerm} 
                      onChange={(e) => {
                        setIsLongTerm(e.target.checked);
                        if (e.target.checked && taskDate === formatDateKey(new Date())) {
                          setTaskDate('');
                        } else if (!e.target.checked && taskDate === '') {
                          setTaskDate(formatDateKey(new Date()));
                        }
                      }} 
                      className="accent-[#A9B1A6] w-4 h-4" 
                    />
                    <span className="text-[11px] font-bold text-gray-800">📌 Mark as Long-Term / Pipeline Task</span>
                  </label>
                  <p className="text-[10px] text-gray-500 mt-1 ml-6">Pins this task to the top of the dashboard for constant visibility, with or without a deadline.</p>
                </div>
              )}
            </div>
          </div>

          <div className="flex gap-4">
            <div className="w-1/2">
              <label className="block text-sm font-bold text-gray-700 mb-1">Company</label>
              <select value={taskCompany} onChange={(e) => setTaskCompany(e.target.value)} className="w-full px-4 py-2 rounded border border-gray-300 bg-white text-sm">
                <option value="" disabled>Select a Company...</option>
                {masterCompanyList.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="w-1/2">
              <label className="block text-sm font-bold text-gray-700 mb-1">Priority Level</label>
              <select value={taskPriority} onChange={(e) => setTaskPriority(e.target.value)} className="w-full px-4 py-2 rounded border border-gray-300 bg-white text-sm">
                <option value="High">High (Red)</option>
                <option value="Standard">Standard (Green)</option>
              </select>
            </div>
          </div>

          {/* PROPERTY & UNIT TAG (OPTIONAL — DEFAULTS TO NONE) */}
          <div className="bg-teal-50/60 p-3 rounded-lg border border-teal-200 flex flex-col gap-2">
            <span className="text-xs font-bold text-teal-950">🏨 Property & Unit Tag (Optional)</span>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] font-bold text-gray-600 mb-0.5">Property</label>
                <select
                  value={propertyName || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (typeof setPropertyName === 'function') setPropertyName(val);
                    if (typeof setUnitName === 'function') setUnitName('');
                  }}
                  className="w-full p-1.5 border border-teal-300 rounded bg-white text-xs font-semibold"
                >
                  <option value="">None (Not property-related)</option>
                  {properties.map(p => (
                    <option key={p.id} value={p.name}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-600 mb-0.5">Area / Unit</label>
                <select
                  value={unitName || ''}
                  disabled={!propertyName}
                  onChange={(e) => typeof setUnitName === 'function' && setUnitName(e.target.value)}
                  className="w-full p-1.5 border border-teal-300 rounded bg-white text-xs font-semibold disabled:opacity-50"
                >
                  <option value="">{propertyName ? `${propertyName} (Whole Property)` : 'Select a property first...'}</option>
                  {filteredUnitsForSelectedProp.map(u => (
                    <option key={u.id} value={u.unit_name}>
                      {u.unit_name}{formatUnitTags(u)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* ATTACH IMAGES / REFERENCE FILES DIRECTLY FROM BUILDER */}
          <div
            onDragOver={(e) => { e.preventDefault(); setIsDraggingFile(true); }}
            onDragLeave={() => setIsDraggingFile(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingFile(false);
              if (e.dataTransfer.files?.length) handleUploadBuilderFiles(e.dataTransfer.files);
            }}
            className={`p-3.5 rounded-lg border-2 border-dashed transition flex flex-col gap-2.5 ${
              isDraggingFile
                ? 'border-amber-600 bg-amber-100/70'
                : 'border-amber-300 bg-white'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) handleUploadBuilderFiles(e.target.files);
              }}
            />

            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-xs font-bold text-amber-950 flex items-center gap-1">
                  📎 Attach Reference Photos or Files
                </span>
                <span className="text-[10px] text-gray-500 block">
                  {isUploadingFile
                    ? '⏳ Compressing & uploading...'
                    : 'Optional — upload or drag and drop images, PDFs, etc. before deploying.'}
                </span>
              </div>
              <button
                type="button"
                disabled={isUploadingFile}
                onClick={() => fileInputRef.current?.click()}
                className="bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 px-3 py-1.5 rounded text-xs font-bold shrink-0 transition disabled:opacity-50"
              >
                {isUploadingFile ? 'Uploading...' : '+ Attach Image / File'}
              </button>
            </div>

            {Array.isArray(taskAttachments) && taskAttachments.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-2 border-t border-gray-100">
                {taskAttachments.map((att, idx) => (
                  <div
                    key={`${att.url}-${idx}`}
                    className="bg-gray-50 border border-gray-300 rounded p-1.5 flex items-center gap-2 text-xs shadow-2xs max-w-full"
                  >
                    {att.isImage ? (
                      <img
                        src={att.url}
                        alt={att.name}
                        className="w-10 h-10 rounded object-cover border border-gray-200 shrink-0"
                      />
                    ) : (
                      <span className="text-base shrink-0">📄</span>
                    )}
                    <span className="text-[11px] font-semibold text-gray-700 truncate max-w-[160px]">
                      {att.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveBuilderAttachment(idx)}
                      title="Remove attachment"
                      className="text-red-500 hover:text-red-700 font-bold text-xs px-1"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: MODULAR LOGIC SETTINGS */}
        <div className="w-full lg:w-1/2 flex flex-col gap-4 overflow-y-auto pb-4">
          <h3 className="font-bold text-gray-500 uppercase tracking-wider text-xs mb-1">Modular Logic Settings</h3>
          
          {isAdmin && (
            <div className="bg-white p-4 rounded border border-gray-200 shadow-sm">
              <h4 className="font-bold text-sm mb-2">Recurrence Engine</h4>
              <select 
                value={recurrenceType}
                onChange={(e) => setRecurrenceType(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded border border-gray-300 bg-gray-50 mb-2 focus:outline-none">
                <option value="once">One-time Task</option>
                <option value="fixed">Recurring Tasks</option>
                <option value="completion">Multi-Step Tasks</option>
              </select>

              {recurrenceType === 'fixed' && (
                <div className="flex flex-col gap-3 mt-3 pt-3 border-t border-gray-100">
                  <div>
                    <span className="block text-xs font-semibold text-gray-600 mb-2">Active Days of the Week:</span>
                    <div className="flex gap-1">
                      {daysOfWeek.map(day => (
                        <button 
                          key={day}
                          type="button"
                          onClick={() => toggleDay(day)}
                          className={`flex-1 py-1 text-xs font-bold rounded border ${activeDays.includes(day) ? 'bg-[#A9B1A6] text-white border-[#A9B1A6]' : 'bg-white text-gray-500 border-gray-300'}`}>
                          {day}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-6">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-gray-600">Repeat every:</span>
                      <input
                        type="number"
                        min="1"
                        value={Math.max(1, Math.round(cadenceDays / 7))}
                        onChange={(e) => setCadenceDays(Math.max(1, Number(e.target.value)) * 7)}
                        className="border border-gray-300 rounded px-2 py-1 text-sm w-16 text-center focus:outline-none"
                      />
                      <span className="text-xs font-semibold text-gray-600">weeks</span>
                    </div>
                  </div>
                </div>
              )}

              {recurrenceType === 'completion' && (
                <div className="flex items-center gap-2 mt-3 pt-3 border-t border-gray-100">
                  <span className="text-sm text-gray-600">Re-deploy task</span>
                  <input type="number" value={cadenceDays} onChange={(e) => setCadenceDays(Number(e.target.value))} className="w-12 p-1 border rounded text-center font-bold" />
                  <span className="text-sm text-gray-600">days after completion</span>
                </div>
              )}
            </div>
          )}

          {isAdmin && recurrenceType === 'completion' && (
            <div className="bg-white p-4 rounded border border-gray-200 shadow-sm">
              <div className="flex justify-between items-center mb-2">
                <h4 className="font-bold text-sm">Multi-Step Task Chaining Engine</h4>
                <button type="button" onClick={handleAddChainedStep} className="text-[10px] font-bold bg-[#A9B1A6] text-white px-2.5 py-1 rounded hover:bg-[#5B7049] transition">+ Add Step</button>
              </div>
              <p className="text-xs text-gray-500 mb-3">Build an automated pipeline of sub tasks triggered upon completion.</p>

              {chainedSteps.length === 0 ? (
                <p className="text-xs text-gray-400 italic">No sub tasks configured.</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {chainedSteps.map((step, idx) => (
                    <div key={idx} className="bg-gray-50 p-3 rounded border border-gray-200 text-xs flex flex-col gap-2.5 relative">
                      <div className="flex justify-between items-center font-bold text-gray-700">
                        <span>Step {idx + 1} Sub Task</span>
                        <button type="button" onClick={() => handleRemoveChainedStep(idx)} className="text-red-600 font-bold hover:underline">Remove</button>
                      </div>
                      
                      <input type="text" value={step.title} onChange={(e) => handleUpdateChainedStep(idx, 'title', e.target.value)} placeholder="Step Title" className="p-1.5 border rounded bg-white" />
                      <textarea rows={2} value={step.desc} onChange={(e) => handleUpdateChainedStep(idx, 'desc', e.target.value)} placeholder="Instructions..." className="p-1.5 border rounded bg-white"></textarea>

                      <div className="flex gap-2">
                        <div className="w-1/2">
                          <label className="block font-bold text-[10px] text-gray-500 mb-0.5">Deployment Offset</label>
                          <div className="flex items-center gap-1">
                            <input type="number" value={step.relativeDays} onChange={(e) => handleUpdateChainedStep(idx, 'relativeDays', Number(e.target.value))} className="w-12 p-1 border rounded bg-white text-center font-bold" />
                            <span className="text-[11px] text-gray-600">days after</span>
                          </div>
                        </div>

                        <div className="w-1/2">
                          <label className="block font-bold text-[10px] text-gray-500 mb-0.5">Assigned to</label>
                          <select value={step.assignee} onChange={(e) => handleUpdateChainedStep(idx, 'assignee', e.target.value)} className="w-full p-1 border rounded bg-white text-xs">
                            <option value="Same as Parent">Same as Parent</option>
                            {teamMembers.map(m => <option key={m.id} value={m.name}>{m.name}</option>)}
                          </select>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="bg-white p-4 rounded border border-gray-200 shadow-sm">
            <h4 className="font-bold text-sm mb-2">
              {isAdmin ? 'Proof of Work & Permissions' : 'Checklist & Permissions'}
            </h4>
            <div className="flex flex-col gap-2">
              <label className={`flex items-center gap-2 text-sm text-gray-700 cursor-pointer ${isAdmin ? 'border-b pb-2 mb-2 border-gray-100' : ''}`}>
                <input type="checkbox" checked={requireChecklist} onChange={(e) => setRequireChecklist(e.target.checked)} className="accent-[#A9B1A6] w-4 h-4" /> Require Checklist Completion (Mandatory items)
              </label>
              
              {requireChecklist && (
                <div className="flex flex-col gap-2 mb-3 bg-gray-50 p-3 rounded border border-gray-200">
                  <div className="flex justify-between items-center mb-1">
                    <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Sub-Checklist Items</span>
                    <button type="button" onClick={handleAddChecklistItem} className="text-[10px] font-bold bg-[#A9B1A6] text-white px-2 py-0.5 rounded">+ Add Item</button>
                  </div>
                  {checklist.map((item, idx) => (
                    <div key={item.id || idx} className="flex gap-2">
                      <input type="text" value={item.text || ''} onChange={(e) => handleUpdateChecklistItem(item.id, e.target.value)} placeholder={`Item ${idx + 1}...`} className="flex-1 p-1.5 text-xs border rounded bg-white" />
                      <button type="button" onClick={() => handleRemoveChecklistItem(item.id)} className="text-red-600 font-bold px-1 hover:text-red-800">✕</button>
                    </div>
                  ))}
                  {checklist.length === 0 && <span className="text-[10px] text-gray-400 italic">No items added.</span>}
                </div>
              )}

              {isAdmin && (
                <>
                  <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                    <input type="checkbox" checked={requiresPhoto} onChange={(e) => setRequiresPhoto(e.target.checked)} className="accent-[#A9B1A6] w-4 h-4" /> Require proof of work upload (Mandatory to complete)
                  </label>

                  <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(requireAiQc)}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        if (typeof setRequireAiQc === 'function') setRequireAiQc(checked);
                        if (checked && typeof setRequiresPhoto === 'function') setRequiresPhoto(true);
                      }}
                      className="accent-blue-600 w-4 h-4"
                    />
                    <span>🤖 Require AI Photo QC (Verify against room standards)</span>
                  </label>

                  {requireAiQc && (
                    <div className="bg-blue-50/70 p-3 rounded border border-blue-200 flex flex-col gap-2 text-xs ml-6">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-blue-900">
                        Target Property & Room Blueprints
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-bold text-gray-600 mb-0.5">Property</label>
                          <select
                            value={propertyName || ''}
                            onChange={(e) => handlePropertySelection(e.target.value)}
                            className="w-full p-1.5 border border-blue-300 rounded bg-white font-bold"
                          >
                            <option value="">Select Property...</option>
                            {properties.map(p => (
                              <option key={p.id} value={p.name}>{p.name}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-gray-600 mb-0.5">Unit / Room</label>
                          <select
                            value={unitName || ''}
                            disabled={!propertyName}
                            onChange={(e) => typeof setUnitName === 'function' && setUnitName(e.target.value)}
                            className="w-full p-1.5 border border-blue-300 rounded bg-white font-bold disabled:opacity-50"
                          >
                            <option value="">Select Unit...</option>
                            {filteredUnitsForSelectedProp.map(u => (
                              <option key={u.id} value={u.unit_name}>
                                {u.unit_name}{formatUnitTags(u)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  )}

                  <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                    <input type="checkbox" checked={requiresComment} onChange={(e) => setRequiresComment(e.target.checked)} className="accent-[#A9B1A6] w-4 h-4" /> Require execution notes/comment to complete
                  </label>
                </>
              )}

              <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer border-t pt-2 mt-1 border-gray-100">
                <input type="checkbox" checked={allowAssigneeDeadlineChange} onChange={(e) => setAllowAssigneeDeadlineChange(e.target.checked)} className="accent-[#A9B1A6] w-4 h-4" /> Allow Employee to Adjust Deadline Date
              </label>
            </div>
          </div>

          {isAdmin && (
            <div className="bg-[#A9B1A6]/10 p-4 rounded border border-[#A9B1A6]/30">
              <h4 className="font-bold text-sm mb-2 text-gray-800">Admin Notification Rules</h4>
              <div className="flex flex-col gap-2">
                <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                  <input type="checkbox" checked={notifyOnComplete} onChange={(e) => setNotifyOnComplete(e.target.checked)} className="accent-[#A9B1A6] w-4 h-4" /> Notify me when task is completed
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                  <input type="checkbox" checked={notifyOnComment} onChange={(e) => setNotifyOnComment(e.target.checked)} className="accent-[#A9B1A6] w-4 h-4" /> Notify me if new comment/files have been added
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                  <input type="checkbox" checked={notifyOnDeadlineChange} onChange={(e) => setNotifyOnDeadlineChange(e.target.checked)} className="accent-[#A9B1A6] w-4 h-4" /> Notify me when employee changes deadline
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                  <input type="checkbox" checked={notifyOnTaskCreated} onChange={(e) => setNotifyOnTaskCreated(e.target.checked)} className="accent-[#A9B1A6] w-4 h-4" /> Notify me when new task has been added
                </label>
              </div>
            </div>
          )}

        </div>
      </div>

      <div className="mt-auto pt-6 border-t border-gray-300 flex justify-end gap-3 flex-wrap">
        {isAdmin && selectedTemplateId && (
          <button
            type="button"
            disabled={isUpdatingTemplate || isUploadingFile}
            onClick={handleUpdateCurrentTemplate}
            className="bg-blue-50 text-blue-900 border border-blue-300 px-5 py-3 rounded font-bold shadow-xs hover:bg-blue-100 transition text-sm flex items-center gap-2 disabled:opacity-50"
          >
            🔄 {isUpdatingTemplate ? 'Updating...' : 'Update Template'}
          </button>
        )}
        {isAdmin && (
          <button 
            type="button" 
            disabled={isUploadingFile}
            onClick={handleSaveAsTemplate} 
            className="bg-gray-200 text-gray-800 px-6 py-3 rounded font-bold shadow-xs hover:bg-gray-300 transition text-sm flex items-center gap-2 disabled:opacity-50"
          >
            💾 Save as Template
          </button>
        )}
        <button
          disabled={isUploadingFile}
          onClick={handleValidateAndDeploy}
          className="bg-[#333333] text-white px-8 py-3 rounded font-bold shadow-sm hover:bg-black transition disabled:opacity-50"
        >
          {isUploadingFile ? 'Waiting for upload...' : 'Deploy Task'}
        </button>
      </div>
    </div>
  );
}