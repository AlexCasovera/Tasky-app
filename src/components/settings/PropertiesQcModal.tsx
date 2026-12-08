// src/components/settings/PropertiesQcModal.tsx
// @ts-nocheck
import { useState, useEffect, useRef } from 'react';
import { compressImage, deleteStorageUrls, API_BASE_URL, formatDateKey } from '../../utils';
import { supabase } from '../../supabaseClient';

const CHECKIN_LEAD_TIME_OPTIONS = [
  { value: 30, label: '30 mins before Check-In' },
  { value: 60, label: '1 hour before Check-In' },
  { value: 90, label: '1.5 hours before Check-In' },
  { value: 120, label: '2 hours before Check-In' },
  { value: 180, label: '3 hours before Check-In' },
  { value: -1, label: "Use Template's Fixed Time" }
];

export default function PropertiesQcModal({
  isOpen,
  onClose,
  currentUserName,
  teamMembers
}) {
  const [qcTab, setQcTab] = useState('properties');
  const [properties, setProperties] = useState([]);
  const [propertyUnits, setPropertyUnits] = useState([]);
  const [qcRules, setQcRules] = useState([]);
  const [savedTemplates, setSavedTemplates] = useState([]);
  const [isSyncingIcal, setIsSyncingIcal] = useState(false);

  // New / Edit Property State
  const [newPropName, setNewPropName] = useState('');
  const [newPropNotes, setNewPropNotes] = useState('');
  const [newPropManager, setNewPropManager] = useState(() => currentUserName || teamMembers[0]?.name || '');
  const [newPropCheckinTime, setNewPropCheckinTime] = useState('15:00');

  const [editingPropId, setEditingPropId] = useState(null);
  const [editPropName, setEditPropName] = useState('');
  const [editPropNotes, setEditPropNotes] = useState('');
  const [editPropManager, setEditPropManager] = useState('');
  const [editPropCheckinTime, setEditPropCheckinTime] = useState('15:00');

  // Workflow Stage Adder State (per property & per unit)
  const [stageSelectByProp, setStageSelectByProp] = useState({});
  const [stageSelectByUnit, setStageSelectByUnit] = useState({});
  const [expandedUnitWorkflowId, setExpandedUnitWorkflowId] = useState(null);

  // New / Edit Unit State
  const [selectedPropForUnit, setSelectedPropForUnit] = useState('');
  const [newUnitName, setNewUnitName] = useState('');
  const [newUnitBlueprints, setNewUnitBlueprints] = useState(['Studio']);
  const [newBlueprintTagInput, setNewBlueprintTagInput] = useState('');
  const [newUnitIcal, setNewUnitIcal] = useState('');
  const [newUnitTemplateTitle, setNewUnitTemplateTitle] = useState('Clean QC');
  const [newUnitCheckinTemplateTitle, setNewUnitCheckinTemplateTitle] = useState('');
  const [newUnitCheckinOffset, setNewUnitCheckinOffset] = useState(60);

  const [editingUnitId, setEditingUnitId] = useState(null);
  const [editUnitName, setEditUnitName] = useState('');
  const [editUnitBlueprints, setEditUnitBlueprints] = useState([]);
  const [editBlueprintTagInput, setEditBlueprintTagInput] = useState('');
  const [editUnitIcal, setEditUnitIcal] = useState('');
  const [editUnitTemplateTitle, setEditUnitTemplateTitle] = useState('Clean QC');
  const [editUnitCheckinTemplateTitle, setEditUnitCheckinTemplateTitle] = useState('');
  const [editUnitCheckinOffset, setEditUnitCheckinOffset] = useState(60);

  // New / Edit AI QC Rule Form
  const [editingRuleId, setEditingRuleId] = useState(null);
  const [ruleBlueprint, setRuleBlueprint] = useState('Office');
  const [ruleAreaName, setRuleAreaName] = useState('');
  const [ruleTitle, setRuleTitle] = useState('');
  const [ruleDescription, setRuleDescription] = useState('');
  const [ruleRefImageUrl, setRuleRefImageUrl] = useState('');
  const [originalRuleRefImageUrl, setOriginalRuleRefImageUrl] = useState('');
  const [isUploadingRefImg, setIsUploadingRefImg] = useState(false);
  const [isDraggingRefImg, setIsDraggingRefImg] = useState(false);
  const [isSavingRule, setIsSavingRule] = useState(false);
  const refFileInputRef = useRef(null);

  const getUnitBlueprints = (unit) => {
    if (Array.isArray(unit.blueprints) && unit.blueprints.length > 0) return unit.blueprints;
    return unit.blueprint ? [unit.blueprint] : [];
  };

  const fetchPropertiesAndQc = async () => {
    const [{ data: propsData }, { data: unitsData }, { data: rulesData }, { data: tplData }] = await Promise.all([
      supabase.from('properties').select('*').order('name'),
      supabase.from('property_units').select('*').order('property_name').order('unit_name'),
      supabase.from('ai_qc_rules').select('*').order('blueprint').order('area_name'),
      supabase.from('task_templates').select('*').order('name')
    ]);
    if (propsData) {
      setProperties(propsData);
      const cedara = propsData.find(p => p.name.toLowerCase().includes('cedara'));
      if (!selectedPropForUnit && propsData.length > 0) {
        setSelectedPropForUnit(cedara ? cedara.id : propsData[0].id);
      }
    }
    if (unitsData) setPropertyUnits(unitsData);
    if (rulesData) setQcRules(rulesData);
    if (tplData) {
      setSavedTemplates(tplData);
      const firstLabel = (tplData[0]?.name || tplData[0]?.title || 'Clean QC').trim();
      if (firstLabel) setNewUnitTemplateTitle(firstLabel);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchPropertiesAndQc();
      if (!newPropManager) {
        setNewPropManager(currentUserName || teamMembers[0]?.name || '');
      }
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const findTemplateByLabel = (label) => {
    const clean = (label || '').trim();
    if (!clean) return null;
    return savedTemplates.find(
      t => (t.name || '').trim() === clean || (t.title || '').trim() === clean
    ) || null;
  };

  const formatOffsetBadge = (mins) => {
    const found = CHECKIN_LEAD_TIME_OPTIONS.find(o => Number(o.value) === Number(mins));
    return found ? found.label : `${mins}m before Check-In`;
  };

  // --- PROPERTY MASTER WORKFLOW TIMELINE HANDLERS ---
  const savePropertyStages = async (propId, nextStages) => {
    setProperties(prev => prev.map(p => (p.id === propId ? { ...p, workflow_stages: nextStages } : p)));
    const { error } = await supabase
      .from('properties')
      .update({ workflow_stages: nextStages })
      .eq('id', propId);
    if (error) alert(`Error updating property timeline: ${error.message}`);
  };

  const handleAddPropertyStage = async (prop) => {
    const currentStages = Array.isArray(prop.workflow_stages) ? prop.workflow_stages : [];
    const chosenLabel = stageSelectByProp[prop.id] || templateChoices[0];
    const matchedTpl = findTemplateByLabel(chosenLabel);

    const newStage = {
      id: `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      templateId: matchedTpl ? String(matchedTpl.id) : null,
      templateTitle: (matchedTpl?.name || matchedTpl?.title || chosenLabel || 'Turnover Clean').trim(),
      requiresRoomAccess: currentStages.length > 0
    };

    await savePropertyStages(prop.id, [...currentStages, newStage]);
  };

  const handleMovePropertyStage = async (prop, index, direction) => {
    const stages = [...(Array.isArray(prop.workflow_stages) ? prop.workflow_stages : [])];
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= stages.length) return;
    [stages[index], stages[targetIdx]] = [stages[targetIdx], stages[index]];
    await savePropertyStages(prop.id, stages);
  };

  const handleToggleStageRoomAccess = async (prop, index) => {
    const stages = (Array.isArray(prop.workflow_stages) ? prop.workflow_stages : []).map((st, idx) =>
      idx === index ? { ...st, requiresRoomAccess: !st.requiresRoomAccess } : st
    );
    await savePropertyStages(prop.id, stages);
  };

  const handleRemovePropertyStage = async (prop, index) => {
    const stages = (Array.isArray(prop.workflow_stages) ? prop.workflow_stages : []).filter((_, idx) => idx !== index);
    await savePropertyStages(prop.id, stages);
  };

  // --- INDIVIDUAL UNIT WORKFLOW TIMELINE HANDLERS ---
  const handleToggleUnitCustomWorkflow = async (unit, prop) => {
    const nextCustom = !unit.use_custom_workflow;
    const existingUnitStages = Array.isArray(unit.workflow_stages) ? unit.workflow_stages : [];
    const propStages = Array.isArray(prop.workflow_stages) ? prop.workflow_stages : [];
    const seededStages =
      nextCustom && existingUnitStages.length === 0
        ? propStages.map(s => ({ ...s, id: `${Date.now()}-${Math.random().toString(36).substring(2, 6)}` }))
        : existingUnitStages;

    setPropertyUnits(prev =>
      prev.map(u =>
        u.id === unit.id ? { ...u, use_custom_workflow: nextCustom, workflow_stages: seededStages } : u
      )
    );
    if (nextCustom) setExpandedUnitWorkflowId(unit.id);

    const { error } = await supabase
      .from('property_units')
      .update({
        use_custom_workflow: nextCustom,
        workflow_stages: seededStages
      })
      .eq('id', unit.id);

    if (error) alert(`Error switching unit workflow mode: ${error.message}`);
  };

  const saveUnitStages = async (unitId, nextStages) => {
    setPropertyUnits(prev =>
      prev.map(u => (u.id === unitId ? { ...u, workflow_stages: nextStages } : u))
    );
    const { error } = await supabase
      .from('property_units')
      .update({ workflow_stages: nextStages })
      .eq('id', unitId);
    if (error) alert(`Error updating room workflow: ${error.message}`);
  };

  const handleAddUnitStage = async (unit) => {
    const currentStages = Array.isArray(unit.workflow_stages) ? unit.workflow_stages : [];
    const chosenLabel = stageSelectByUnit[unit.id] || templateChoices[0];
    const matchedTpl = findTemplateByLabel(chosenLabel);

    const newStage = {
      id: `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      templateId: matchedTpl ? String(matchedTpl.id) : null,
      templateTitle: (matchedTpl?.name || matchedTpl?.title || chosenLabel || 'Turnover Clean').trim(),
      requiresRoomAccess: currentStages.length > 0
    };

    await saveUnitStages(unit.id, [...currentStages, newStage]);
  };

  const handleMoveUnitStage = async (unit, index, direction) => {
    const stages = [...(Array.isArray(unit.workflow_stages) ? unit.workflow_stages : [])];
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= stages.length) return;
    [stages[index], stages[targetIdx]] = [stages[targetIdx], stages[index]];
    await saveUnitStages(unit.id, stages);
  };

  const handleToggleUnitStageRoomAccess = async (unit, index) => {
    const stages = (Array.isArray(unit.workflow_stages) ? unit.workflow_stages : []).map((st, idx) =>
      idx === index ? { ...st, requiresRoomAccess: !st.requiresRoomAccess } : st
    );
    await saveUnitStages(unit.id, stages);
  };

  const handleRemoveUnitStage = async (unit, index) => {
    const stages = (Array.isArray(unit.workflow_stages) ? unit.workflow_stages : []).filter((_, idx) => idx !== index);
    await saveUnitStages(unit.id, stages);
  };

  const handleTriggerIcalSync = async (specificUnitId = null, silent = false) => {
    const missingMgrProps = properties.filter(p => !(p.turnover_manager || '').trim());
    if (missingMgrProps.length > 0) {
      if (!silent) {
        alert(
          `⚠️ Please assign a Turnover Clean Manager to every property first:\n\n` +
          missingMgrProps.map(p => `• ${p.name}`).join('\n')
        );
      }
      return;
    }

    setIsSyncingIcal(true);
    try {
      const payload = specificUnitId ? { unitId: specificUnitId } : {};

      const res = await fetch(`${API_BASE_URL}/api/sync-ical`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const rawText = await res.text();
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`Server returned non-JSON response (HTTP ${res.status}).`);
      }

      if (!res.ok) throw new Error(data.error || 'Sync failed');

      if (!silent) {
        const unitBreakdown = Array.isArray(data.units) && data.units.length > 0
          ? `\n\n📋 Feed Breakdown:\n${data.units
              .map(u => `• ${u.unit}: ${u.reservationsFound} guest stay(s), ${u.blockedIgnored} blocked ignored`)
              .join('\n')}`
          : '';

        const warningLines = Array.isArray(data.warnings) && data.warnings.length > 0
          ? `\n\n⚠️ Notices:\n${data.warnings.map(w => `• ${w}`).join('\n')}`
          : '';

        alert(
          `✅ iCal Sync Complete!\n\n` +
          `• New Tasks Created: ${data.created}\n` +
          `• Existing Tasks Updated: ${data.updated}\n` +
          `• Cancelled Stays Removed: ${data.cancelled}` +
          unitBreakdown +
          warningLines
        );
      }
    } catch (err) {
      if (!silent) alert(`iCal Sync Error: ${err.message}`);
    } finally {
      setIsSyncingIcal(false);
    }
  };

  const handleCreateProperty = async () => {
    if (!newPropName.trim()) return alert('Enter a property name (e.g., The Cedara).');
    if (!newPropManager.trim()) return alert('Select a required Turnover Clean Manager for this property.');

    const { error } = await supabase.from('properties').insert({
      name: newPropName.trim(),
      notes: newPropNotes.trim(),
      turnover_manager: newPropManager.trim(),
      default_checkin_time: newPropCheckinTime || '15:00',
      workflow_stages: []
    });
    if (error) return alert(`Error adding property: ${error.message}`);
    setNewPropName('');
    setNewPropNotes('');
    fetchPropertiesAndQc();
  };

  const handleStartEditProperty = (prop) => {
    setEditingPropId(prop.id);
    setEditPropName(prop.name || '');
    setEditPropNotes(prop.notes || '');
    setEditPropManager(prop.turnover_manager || currentUserName || teamMembers[0]?.name || '');
    setEditPropCheckinTime(prop.default_checkin_time || '15:00');
  };

  const handleSaveEditProperty = async (prop) => {
    const trimmedName = editPropName.trim();
    if (!trimmedName) return alert('Property name cannot be empty.');
    if (!editPropManager.trim()) return alert('A Turnover Clean Manager is required for every property.');

    const { error } = await supabase
      .from('properties')
      .update({
        name: trimmedName,
        notes: editPropNotes.trim(),
        turnover_manager: editPropManager.trim(),
        default_checkin_time: editPropCheckinTime || '15:00'
      })
      .eq('id', prop.id);

    if (error) return alert(`Error updating property: ${error.message}`);

    if (trimmedName !== prop.name) {
      await supabase
        .from('property_units')
        .update({ property_name: trimmedName })
        .eq('property_name', prop.name);

      await supabase
        .from('tasks')
        .update({ property_name: trimmedName })
        .eq('property_name', prop.name);
    }

    setEditingPropId(null);
    fetchPropertiesAndQc();
  };

  const handleDeleteProperty = async (prop) => {
    if (!window.confirm(`Delete "${prop.name}" and all its units?`)) return;
    await supabase.from('properties').delete().eq('id', prop.id);
    fetchPropertiesAndQc();
  };

  const addNewUnitBlueprintTag = (tag) => {
    const clean = tag.trim();
    if (!clean) return;
    setNewUnitBlueprints(prev => (prev.includes(clean) ? prev : [...prev, clean]));
    setNewBlueprintTagInput('');
  };

  const removeNewUnitBlueprintTag = (tag) => {
    setNewUnitBlueprints(prev => prev.filter(t => t !== tag));
  };

  const addEditUnitBlueprintTag = (tag) => {
    const clean = tag.trim();
    if (!clean) return;
    setEditUnitBlueprints(prev => (prev.includes(clean) ? prev : [...prev, clean]));
    setEditBlueprintTagInput('');
  };

  const removeEditUnitBlueprintTag = (tag) => {
    setEditUnitBlueprints(prev => prev.filter(t => t !== tag));
  };

  const handleCreateUnit = async () => {
    const parentProp = properties.find(p => p.id === selectedPropForUnit);
    if (!parentProp) return alert('Please select a parent property.');
    if (!(parentProp.turnover_manager || '').trim()) {
      return alert(`Please assign a Turnover Clean Manager to "${parentProp.name}" before adding units.`);
    }
    if (!newUnitName.trim()) return alert('Enter a unit/room name (e.g., Craftsman S1 - Mesquite Suite).');

    const finalTags = newBlueprintTagInput.trim()
      ? [...new Set([...newUnitBlueprints, newBlueprintTagInput.trim()])]
      : newUnitBlueprints;

    if (finalTags.length === 0) return alert('Add at least one Blueprint tag (e.g., Office, Studio, Balcony).');

    const matchedTpl = findTemplateByLabel(newUnitTemplateTitle);
    const matchedCheckinTpl = findTemplateByLabel(newUnitCheckinTemplateTitle);
    const todayStr = formatDateKey(new Date());

    const { error } = await supabase.from('property_units').insert({
      property_id: parentProp.id,
      property_name: parentProp.name,
      unit_name: newUnitName.trim(),
      blueprint: finalTags[0],
      blueprints: finalTags,
      ical_url: newUnitIcal.trim(),
      sync_start_date: todayStr,
      default_template_id: matchedTpl ? String(matchedTpl.id) : null,
      default_template_title: (matchedTpl?.name || matchedTpl?.title || newUnitTemplateTitle || 'Clean QC').trim(),
      default_company: matchedTpl?.company || 'Casovera',
      checkin_template_id: matchedCheckinTpl ? String(matchedCheckinTpl.id) : null,
      checkin_template_title: matchedCheckinTpl ? (matchedCheckinTpl.name || matchedCheckinTpl.title).trim() : null,
      checkin_offset_minutes: Number(newUnitCheckinOffset ?? 60),
      use_custom_workflow: false,
      workflow_stages: []
    });
    if (error) return alert(`Error adding unit: ${error.message}`);
    setNewUnitName('');
    setNewBlueprintTagInput('');
    setNewUnitIcal('');
    fetchPropertiesAndQc();
  };

  const handleStartEditUnit = (unit) => {
    setEditingUnitId(unit.id);
    setEditUnitName(unit.unit_name || '');
    setEditUnitBlueprints(getUnitBlueprints(unit));
    setEditBlueprintTagInput('');
    setEditUnitIcal(unit.ical_url || '');
    const matched = savedTemplates.find(t => String(t.id) === String(unit.default_template_id));
    setEditUnitTemplateTitle(
      (matched?.name || matched?.title || unit.default_template_title || 'Clean QC').trim()
    );
    const matchedCi = savedTemplates.find(t => String(t.id) === String(unit.checkin_template_id));
    setEditUnitCheckinTemplateTitle(
      (matchedCi?.name || matchedCi?.title || unit.checkin_template_title || '').trim()
    );
    setEditUnitCheckinOffset(Number(unit.checkin_offset_minutes ?? 60));
  };

  const handleSaveEditUnit = async (unit) => {
    const trimmedUnit = editUnitName.trim();
    const finalTags = editBlueprintTagInput.trim()
      ? [...new Set([...editUnitBlueprints, editBlueprintTagInput.trim()])]
      : editUnitBlueprints;

    if (!trimmedUnit || finalTags.length === 0) {
      return alert('Unit name and at least one Blueprint tag are required.');
    }

    const todayStr = formatDateKey(new Date());
    const oldUrl = (unit.ical_url || '').trim();
    const newUrl = (editUnitIcal || '').trim();
    const urlChanged = oldUrl !== newUrl;
    const isReplacingLiveLink = Boolean(oldUrl && urlChanged);

    if (isReplacingLiveLink) {
      const confirmed = window.confirm(
        newUrl
          ? `You are replacing the iCal link for "${trimmedUnit}".\n\n` +
            `• All past and completed cleans before ${todayStr} will be KEPT.\n` +
            `• Uncompleted future cleans from ${todayStr} onward from the old link will be REPLACED by the new calendar.\n\n` +
            `Continue?`
          : `You are removing the iCal link for "${trimmedUnit}".\n\n` +
            `• All past and completed cleans before ${todayStr} will be KEPT.\n` +
            `• Uncompleted future cleans from ${todayStr} onward from the old link will be REMOVED.\n\n` +
            `Continue?`
      );
      if (!confirmed) return;

      const { error: purgeErr } = await supabase
        .from('tasks')
        .delete()
        .eq('ical_unit_id', unit.id)
        .gte('date', todayStr)
        .neq('status', 'completed');

      if (purgeErr) {
        return alert(`Could not clear future tasks from old calendar: ${purgeErr.message}`);
      }
    }

    const matchedTpl = findTemplateByLabel(editUnitTemplateTitle);
    const matchedCheckinTpl = findTemplateByLabel(editUnitCheckinTemplateTitle);

    const { error } = await supabase
      .from('property_units')
      .update({
        unit_name: trimmedUnit,
        blueprint: finalTags[0],
        blueprints: finalTags,
        ical_url: newUrl,
        ...(urlChanged ? { sync_start_date: todayStr } : {}),
        default_template_id: matchedTpl ? String(matchedTpl.id) : null,
        default_template_title: (matchedTpl?.name || matchedTpl?.title || editUnitTemplateTitle || 'Clean QC').trim(),
        default_company: matchedTpl?.company || unit.default_company || 'Casovera',
        checkin_template_id: matchedCheckinTpl ? String(matchedCheckinTpl.id) : null,
        checkin_template_title: matchedCheckinTpl ? (matchedCheckinTpl.name || matchedCheckinTpl.title).trim() : null,
        checkin_offset_minutes: Number(editUnitCheckinOffset ?? 60)
      })
      .eq('id', unit.id);

    if (error) return alert(`Error updating unit: ${error.message}`);

    if (trimmedUnit !== unit.unit_name) {
      await supabase
        .from('tasks')
        .update({ unit_name: trimmedUnit })
        .eq('property_name', unit.property_name)
        .eq('unit_name', unit.unit_name);
    }

    setEditingUnitId(null);
    await fetchPropertiesAndQc();

    if (newUrl && urlChanged) {
      await handleTriggerIcalSync(unit.id, false);
    }
  };

  const handleDeleteUnit = async (unit) => {
    if (!window.confirm(`Remove unit "${unit.unit_name}"?`)) return;
    await supabase.from('property_units').delete().eq('id', unit.id);
    fetchPropertiesAndQc();
  };

  const handleUploadGoldenReference = async (file) => {
    if (!file || !file.type.startsWith('image/')) return alert('Please select or drop an image file.');
    setIsUploadingRefImg(true);
    try {
      const compressed = await compressImage(file, 1280, 1280, 0.75);
      const ext = compressed.name?.split('.').pop() || 'jpg';
      const fileName = `qc-ref-${Date.now()}-${Math.random().toString(36).substring(2, 6)}.${ext}`;
      const { error: upErr } = await supabase.storage.from('task-proofs').upload(fileName, compressed);
      if (upErr) throw upErr;
      const { data } = supabase.storage.from('task-proofs').getPublicUrl(fileName);

      if (ruleRefImageUrl && ruleRefImageUrl !== originalRuleRefImageUrl) {
        await deleteStorageUrls([ruleRefImageUrl]);
      }

      setRuleRefImageUrl(data.publicUrl);
    } catch (err) {
      alert(`Reference photo upload failed: ${err.message}`);
    } finally {
      setIsUploadingRefImg(false);
      if (refFileInputRef.current) refFileInputRef.current.value = '';
    }
  };

  const resetRuleForm = async (discardUnsavedUpload = true) => {
    if (discardUnsavedUpload && ruleRefImageUrl && ruleRefImageUrl !== originalRuleRefImageUrl) {
      await deleteStorageUrls([ruleRefImageUrl]);
    }
    setEditingRuleId(null);
    setRuleAreaName('');
    setRuleTitle('');
    setRuleDescription('');
    setRuleRefImageUrl('');
    setOriginalRuleRefImageUrl('');
    setIsDraggingRefImg(false);
  };

  const handleEditRule = (rule) => {
    setEditingRuleId(rule.id);
    setRuleBlueprint(rule.blueprint || 'Office');
    setRuleAreaName(rule.area_name || '');
    setRuleTitle(rule.rule_title || '');
    setRuleDescription(rule.rule_description || '');
    setRuleRefImageUrl(rule.reference_image_url || '');
    setOriginalRuleRefImageUrl(rule.reference_image_url || '');
  };

  const handleSaveQcRule = async () => {
    if (!ruleBlueprint.trim() || !ruleAreaName.trim() || !ruleTitle.trim() || !ruleDescription.trim()) {
      return alert('Blueprint, Area Name, Rule Title, and Instructions are all required.');
    }
    setIsSavingRule(true);
    const nextRefUrl = ruleRefImageUrl.trim();
    const payload = {
      blueprint: ruleBlueprint.trim(),
      area_name: ruleAreaName.trim(),
      rule_title: ruleTitle.trim(),
      rule_description: ruleDescription.trim(),
      requires_balcony: false,
      reference_image_url: nextRefUrl,
      active: true
    };

    try {
      if (editingRuleId) {
        const { error } = await supabase.from('ai_qc_rules').update(payload).eq('id', editingRuleId);
        if (error) throw error;
        if (originalRuleRefImageUrl && originalRuleRefImageUrl !== nextRefUrl) {
          await deleteStorageUrls([originalRuleRefImageUrl]);
        }
      } else {
        const { error } = await supabase.from('ai_qc_rules').insert(payload);
        if (error) throw error;
      }
      await resetRuleForm(false);
      await fetchPropertiesAndQc();
    } catch (err) {
      alert(`Error saving AI QC rule: ${err.message}`);
    } finally {
      setIsSavingRule(false);
    }
  };

  const handleDeleteRule = async (rule) => {
    if (!window.confirm(`Delete QC rule "${rule.rule_title}"?`)) return;
    if (rule.reference_image_url) {
      await deleteStorageUrls([rule.reference_image_url]);
    }
    await supabase.from('ai_qc_rules').delete().eq('id', rule.id);
    if (editingRuleId === rule.id) await resetRuleForm(false);
    fetchPropertiesAndQc();
  };

  const allUnitTags = propertyUnits.flatMap(u => getUnitBlueprints(u));
  const distinctBlueprints = [...new Set(['Office', 'Studio', 'Penthouse_2B2B', 'Balcony', ...allUnitTags, ...qcRules.map(r => r.blueprint)])];
  const templateChoices = [
    ...new Set(
      savedTemplates
        .map(t => (t.name || t.title || '').trim())
        .filter(Boolean)
    )
  ];
  if (templateChoices.length === 0) templateChoices.push('Clean QC');

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50"
      onMouseDown={(e) => { e.stopPropagation(); onClose(); }}
    >
      <div
        className="bg-[#F4F3ED] max-w-3xl w-full max-h-[90vh] rounded-lg shadow-2xl p-6 border border-gray-300 flex flex-col gap-4 overflow-hidden animate-fade-in"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-center border-b border-gray-300 pb-3">
          <div>
            <h2 className="text-xl font-serif font-bold text-gray-900">🏨 Properties, Units & AI QC Standards</h2>
            <p className="text-xs text-gray-500">Manage parent properties, master or per-room turnover workflows, check-in prep lead times & AI QC rules.</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 font-bold text-lg">✕</button>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setQcTab('properties')}
            className={`flex-1 py-2 text-xs font-bold rounded-lg border transition ${
              qcTab === 'properties' ? 'bg-[#333333] text-white border-black' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
            }`}
          >
            🏢 Properties, Units & Workflows ({propertyUnits.length})
          </button>
          <button
            type="button"
            onClick={() => setQcTab('rules')}
            className={`flex-1 py-2 text-xs font-bold rounded-lg border transition ${
              qcTab === 'rules' ? 'bg-[#333333] text-white border-black' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
            }`}
          >
            🤖 AI QC Rules & Golden Photos ({qcRules.length})
          </button>
        </div>

        {qcTab === 'rules' ? (
          <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-4">
            <div className="bg-white p-4 rounded-lg border border-blue-200 flex flex-col gap-3 shadow-2xs">
              <div className="flex justify-between items-center border-b border-gray-100 pb-1.5">
                <span className="text-xs font-bold uppercase tracking-wider text-blue-950">
                  {editingRuleId ? '✏️ Edit AI QC Rule' : '+ Add Modular AI QC Rule'}
                </span>
                {editingRuleId && (
                  <button type="button" onClick={() => resetRuleForm(true)} className="text-xs text-gray-500 hover:underline font-bold">
                    Cancel Edit
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div>
                  <label className="block text-[10px] font-bold text-gray-600 uppercase mb-1">Blueprint Tag</label>
                  <input
                    type="text"
                    list="blueprint-options"
                    value={ruleBlueprint}
                    onChange={(e) => setRuleBlueprint(e.target.value)}
                    placeholder="e.g., Office, Studio, Balcony"
                    className="w-full p-2 border border-gray-300 rounded bg-white font-bold"
                  />
                  <datalist id="blueprint-options">
                    {distinctBlueprints.map(bp => <option key={bp} value={bp} />)}
                  </datalist>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-gray-600 uppercase mb-1">Area / Zone Name</label>
                  <input
                    type="text"
                    value={ruleAreaName}
                    onChange={(e) => setRuleAreaName(e.target.value)}
                    placeholder="e.g., Meeting Area, Kitchen, Bed"
                    className="w-full p-2 border border-gray-300 rounded bg-white"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-gray-600 uppercase mb-1">Rule Title</label>
                  <input
                    type="text"
                    value={ruleTitle}
                    onChange={(e) => setRuleTitle(e.target.value)}
                    placeholder="e.g., Benches & Bolster Pillows"
                    className="w-full p-2 border border-gray-300 rounded bg-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-gray-600 uppercase mb-1">AI Inspection Prompt / Standard</label>
                <textarea
                  rows={2}
                  value={ruleDescription}
                  onChange={(e) => setRuleDescription(e.target.value)}
                  placeholder="Describe exactly what the AI should verify (alignment, pillow placement, items present)..."
                  className="w-full p-2 text-xs border border-gray-300 rounded bg-white"
                />
              </div>

              <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 pt-1">
                <div
                  onDragOver={(e) => { e.preventDefault(); setIsDraggingRefImg(true); }}
                  onDragLeave={() => setIsDraggingRefImg(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingRefImg(false);
                    if (e.dataTransfer.files?.[0]) handleUploadGoldenReference(e.dataTransfer.files[0]);
                  }}
                  onClick={() => !isUploadingRefImg && refFileInputRef.current?.click()}
                  className={`flex-1 p-2.5 rounded-lg border-2 border-dashed cursor-pointer transition flex items-center justify-between gap-3 ${
                    isDraggingRefImg
                      ? 'border-blue-600 bg-blue-100/80'
                      : 'border-blue-300 bg-blue-50/50 hover:bg-blue-50'
                  }`}
                >
                  <input
                    ref={refFileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.[0]) handleUploadGoldenReference(e.target.files[0]);
                    }}
                  />

                  <div className="flex items-center gap-2.5 min-w-0">
                    {ruleRefImageUrl ? (
                      <img src={ruleRefImageUrl} alt="Reference" className="w-11 h-11 rounded object-cover border border-gray-300 shrink-0" />
                    ) : (
                      <span className="text-xl shrink-0">📷</span>
                    )}
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-blue-950 block truncate">
                        {isUploadingRefImg
                          ? '⏳ Compressing & uploading reference photo...'
                          : isDraggingRefImg
                          ? 'Drop Golden Reference Photo here'
                          : ruleRefImageUrl
                          ? '✓ Golden Reference Photo Attached (Drag or click to replace)'
                          : 'Drag & drop Golden Reference Photo here, or click to browse'}
                      </span>
                      <span className="text-[10px] text-gray-500 block">
                        Auto-compressed before upload to keep storage usage minimal.
                      </span>
                    </div>
                  </div>

                  {ruleRefImageUrl && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRuleRefImageUrl('');
                      }}
                      className="text-[10px] text-red-600 font-bold hover:underline shrink-0 px-2 py-1"
                    >
                      Remove
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={isSavingRule || isUploadingRefImg}
                  onClick={handleSaveQcRule}
                  className="bg-[#5B7049] hover:bg-[#465638] text-white px-5 py-2.5 rounded-lg text-xs font-bold shadow-2xs transition shrink-0"
                >
                  {isSavingRule ? 'Saving...' : editingRuleId ? 'Update Rule' : '+ Save QC Rule'}
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              {qcRules.map(rule => (
                <div key={rule.id} className="bg-white p-3 rounded-lg border border-gray-200 flex justify-between items-start gap-3 text-xs shadow-2xs">
                  <div className="flex items-start gap-3 min-w-0">
                    {rule.reference_image_url ? (
                      <img src={rule.reference_image_url} alt={rule.rule_title} className="w-14 h-14 rounded object-cover border border-gray-300 shrink-0" />
                    ) : (
                      <div className="w-14 h-14 rounded bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-400 text-xs shrink-0 text-center p-1">
                        No Ref Photo
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="bg-blue-100 text-blue-900 px-2 py-0.5 rounded font-bold text-[10px] uppercase">
                          {rule.blueprint}
                        </span>
                        <span className="font-bold text-gray-900">{rule.area_name} — {rule.rule_title}</span>
                      </div>
                      <p className="text-[11px] text-gray-600 mt-1">{rule.rule_description}</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button type="button" onClick={() => handleEditRule(rule)} className="text-blue-600 font-bold hover:underline">
                      Edit
                    </button>
                    <button type="button" onClick={() => handleDeleteRule(rule)} className="text-red-500 font-bold hover:underline">
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-4">
            {/* ICAL SYNC BAR */}
            <div className="bg-purple-50 border border-purple-300 rounded-lg p-3 flex items-center justify-between gap-2 flex-wrap text-xs">
              <div>
                <span className="font-bold text-purple-950 block">📅 Automated iCal Sync (Check-Outs & Check-Ins)</span>
                <span className="text-[11px] text-purple-800">
                  Syncs checkout turnovers and optional pre-arrival check-in prep tasks from each unit's cutover date forward.
                </span>
              </div>
              <button
                type="button"
                disabled={isSyncingIcal}
                onClick={() => handleTriggerIcalSync()}
                className="bg-purple-700 hover:bg-purple-800 text-white px-3.5 py-2 rounded font-bold shadow-2xs transition disabled:opacity-50 shrink-0"
              >
                {isSyncingIcal ? '⏳ Syncing Feeds...' : '⚡ Sync All iCal Feeds Now'}
              </button>
            </div>

            {/* ADD PARENT PROPERTY */}
            <div className="bg-white p-4 rounded-lg border border-gray-200 flex flex-col gap-2 text-xs">
              <span className="font-bold uppercase tracking-wider text-gray-700">+ Add Parent Property (Hotel / Office / Client)</span>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <input
                  type="text"
                  value={newPropName}
                  onChange={(e) => setNewPropName(e.target.value)}
                  placeholder="Property Name (e.g., The Cedara)"
                  className="p-2 border border-gray-300 rounded bg-white font-bold"
                />
                <input
                  type="text"
                  value={newPropNotes}
                  onChange={(e) => setNewPropNotes(e.target.value)}
                  placeholder="Notes (optional)"
                  className="p-2 border border-gray-300 rounded bg-white"
                />
                <select
                  value={newPropManager}
                  onChange={(e) => setNewPropManager(e.target.value)}
                  required
                  className="p-2 border border-purple-300 rounded bg-purple-50/40 font-bold text-purple-950"
                >
                  <option value="" disabled>Select Clean Manager...</option>
                  {teamMembers.map(m => (
                    <option key={m.id} value={m.name}>Mgr: {m.name}</option>
                  ))}
                </select>
                <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-300 rounded px-2">
                  <span className="text-[10px] font-bold text-gray-600 shrink-0">🕒 Check-In:</span>
                  <input
                    type="time"
                    value={newPropCheckinTime}
                    onChange={(e) => setNewPropCheckinTime(e.target.value)}
                    title="Standard Guest Check-In Time (used for Check-In Prep lead time & 30-min QC cutoff)"
                    className="w-full p-1 text-xs font-bold bg-transparent focus:outline-none"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleCreateProperty}
                  className="bg-[#333333] hover:bg-black text-white px-4 py-2 rounded font-bold"
                >
                  Add Property
                </button>
              </div>
            </div>

            {/* ADD CHILD UNIT / ROOM WITH DUAL CHECK-OUT & CHECK-IN TEMPLATES */}
            <div className="bg-white p-4 rounded-lg border border-gray-200 flex flex-col gap-2.5 text-xs">
              <span className="font-bold uppercase tracking-wider text-gray-700">+ Add Child Unit / Room</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={selectedPropForUnit}
                  onChange={(e) => setSelectedPropForUnit(e.target.value)}
                  className="p-2 border border-gray-300 rounded bg-white font-bold"
                >
                  <option value="">Select Parent Property...</option>
                  {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>

                <input
                  type="text"
                  value={newUnitName}
                  onChange={(e) => setNewUnitName(e.target.value)}
                  placeholder="Unit Name (e.g., Craftsman S1 - Mesquite Suite)"
                  className="p-2 border border-gray-300 rounded bg-white font-bold"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="flex flex-col gap-1">
                  <span className="text-[10px] font-bold text-purple-900 uppercase">Check-Out Trigger (Fallback if no Timeline):</span>
                  <select
                    value={newUnitTemplateTitle}
                    onChange={(e) => setNewUnitTemplateTitle(e.target.value)}
                    className="p-2 border border-purple-300 rounded bg-purple-50/40 font-bold text-purple-950"
                  >
                    {templateChoices.map(title => (
                      <option key={title} value={title}>Check-Out: {title}</option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-[10px] font-bold text-teal-900 uppercase">Check-In Trigger (Optional Pre-Arrival Prep):</span>
                  <select
                    value={newUnitCheckinTemplateTitle}
                    onChange={(e) => setNewUnitCheckinTemplateTitle(e.target.value)}
                    className="p-2 border border-teal-300 rounded bg-teal-50/40 font-bold text-teal-950"
                  >
                    <option value="">Check-In: None</option>
                    {templateChoices.map(title => (
                      <option key={title} value={title}>Check-In: {title}</option>
                    ))}
                  </select>
                </div>
              </div>

              {newUnitCheckinTemplateTitle && (
                <div className="bg-teal-50/70 border border-teal-200 rounded p-2 flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[10px] font-bold text-teal-950 uppercase">
                    ⏱️ Check-In Prep Start Window (Relative to Property Check-In Time):
                  </span>
                  <select
                    value={newUnitCheckinOffset}
                    onChange={(e) => setNewUnitCheckinOffset(Number(e.target.value))}
                    className="p-1.5 border border-teal-300 rounded bg-white font-bold text-teal-950 text-xs"
                  >
                    {CHECKIN_LEAD_TIME_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
              )}

              {/* MULTI-TAG BLUEPRINT PICKER */}
              <div className="bg-blue-50/50 p-2.5 rounded border border-blue-200 flex flex-col gap-2">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-blue-950">
                    Assigned Blueprint Tags (Combine multiple standards):
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {distinctBlueprints.filter(bp => !newUnitBlueprints.includes(bp)).map(bp => (
                      <button
                        key={bp}
                        type="button"
                        onClick={() => addNewUnitBlueprintTag(bp)}
                        className="text-[10px] font-bold bg-white hover:bg-blue-100 text-blue-900 border border-blue-300 px-2 py-0.5 rounded transition"
                      >
                        + {bp}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {newUnitBlueprints.map(tag => (
                    <span key={tag} className="bg-blue-600 text-white px-2.5 py-0.5 rounded-full text-[11px] font-bold flex items-center gap-1.5">
                      {tag}
                      <button type="button" onClick={() => removeNewUnitBlueprintTag(tag)} className="hover:text-red-200 font-bold">
                        ✕
                      </button>
                    </span>
                  ))}
                  <div className="flex items-center gap-1 flex-1 min-w-[160px]">
                    <input
                      type="text"
                      value={newBlueprintTagInput}
                      onChange={(e) => setNewBlueprintTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addNewUnitBlueprintTag(newBlueprintTagInput);
                        }
                      }}
                      placeholder="Type custom tag & press Enter..."
                      className="flex-1 p-1.5 text-xs border border-gray-300 rounded bg-white"
                    />
                    {newBlueprintTagInput.trim() && (
                      <button
                        type="button"
                        onClick={() => addNewUnitBlueprintTag(newBlueprintTagInput)}
                        className="bg-blue-700 text-white px-2.5 py-1.5 rounded text-[11px] font-bold"
                      >
                        Add
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  type="url"
                  value={newUnitIcal}
                  onChange={(e) => setNewUnitIcal(e.target.value)}
                  placeholder="Paste .ics iCal Calendar URL..."
                  className="flex-1 p-2 border border-gray-300 rounded bg-white"
                />
                <button
                  type="button"
                  onClick={handleCreateUnit}
                  className="bg-[#5B7049] hover:bg-[#465638] text-white px-4 py-2 rounded font-bold"
                >
                  + Add Unit
                </button>
              </div>
            </div>

            {/* GROUPED PROPERTIES, MASTER/ROOM WORKFLOW TIMELINES & UNITS LIST */}
            <div className="flex flex-col gap-3">
              {properties.map(prop => {
                const childUnits = propertyUnits.filter(u => u.property_id === prop.id || u.property_name === prop.name);
                const isEditingThisProp = editingPropId === prop.id;
                const hasManager = Boolean((prop.turnover_manager || '').trim());
                const stages = Array.isArray(prop.workflow_stages) ? prop.workflow_stages : [];

                return (
                  <div key={prop.id} className="bg-white p-3.5 rounded-lg border border-gray-200 text-xs shadow-2xs">
                    {isEditingThisProp ? (
                      <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 pb-2.5 mb-2">
                        <input
                          type="text"
                          value={editPropName}
                          onChange={(e) => setEditPropName(e.target.value)}
                          placeholder="Property Name"
                          className="flex-1 min-w-[130px] p-1.5 border border-blue-300 rounded bg-blue-50/40 font-bold"
                        />
                        <input
                          type="text"
                          value={editPropNotes}
                          onChange={(e) => setEditPropNotes(e.target.value)}
                          placeholder="Location / Notes"
                          className="flex-1 min-w-[120px] p-1.5 border border-gray-300 rounded bg-white"
                        />
                        <select
                          value={editPropManager}
                          onChange={(e) => setEditPropManager(e.target.value)}
                          className="p-1.5 border border-purple-300 rounded bg-white font-bold"
                        >
                          <option value="" disabled>Select Clean Manager...</option>
                          {teamMembers.map(m => (
                            <option key={m.id} value={m.name}>{m.name}</option>
                          ))}
                        </select>
                        <div className="flex items-center gap-1 bg-gray-50 border border-gray-300 rounded px-2 py-1">
                          <span className="text-[10px] font-bold text-gray-600">Check-In:</span>
                          <input
                            type="time"
                            value={editPropCheckinTime}
                            onChange={(e) => setEditPropCheckinTime(e.target.value)}
                            className="text-xs font-bold bg-transparent"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSaveEditProperty(prop)}
                          className="bg-emerald-700 text-white px-3 py-1.5 rounded font-bold hover:bg-emerald-800"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingPropId(null)}
                          className="text-gray-500 font-bold hover:underline px-1"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex justify-between items-center border-b border-gray-100 pb-2 mb-2 flex-wrap gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm text-gray-900">🏢 {prop.name}</span>
                          {prop.notes && <span className="text-gray-400">({prop.notes})</span>}
                          <span className="bg-gray-100 text-gray-700 border border-gray-300 px-2 py-0.5 rounded text-[10px] font-bold">
                            🕒 Standard Check-In: {prop.default_checkin_time || '15:00'}
                          </span>
                        </div>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => handleStartEditProperty(prop)}
                            className="text-blue-600 font-bold hover:underline"
                          >
                            Edit Property
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteProperty(prop)}
                            className="text-red-500 font-bold hover:underline"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    )}

                    {/* REQUIRED TURNOVER CLEAN MANAGER SELECTOR */}
                    <div className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border mb-2.5 flex-wrap ${
                      hasManager ? 'bg-purple-50/60 border-purple-200' : 'bg-red-50 border-red-300'
                    }`}>
                      <span className={`text-[10px] font-bold uppercase tracking-wider shrink-0 ${
                        hasManager ? 'text-purple-950' : 'text-red-800'
                      }`}>
                        {hasManager
                          ? '🔔 Turnover Clean Manager (Stage 1 Auto-Assigned):'
                          : '⚠️ Required: Select Turnover Clean Manager:'}
                      </span>
                      <select
                        value={prop.turnover_manager || ''}
                        onChange={async (e) => {
                          const mgr = e.target.value;
                          if (!mgr) return;
                          setProperties(prev => prev.map(p => p.id === prop.id ? { ...p, turnover_manager: mgr } : p));
                          const { error } = await supabase
                            .from('properties')
                            .update({ turnover_manager: mgr })
                            .eq('id', prop.id);
                          if (error) alert(`Error saving Turnover Manager: ${error.message}`);
                        }}
                        className={`text-xs font-bold p-1 border rounded bg-white ${
                          hasManager ? 'border-purple-300' : 'border-red-400 text-red-900'
                        }`}
                      >
                        {!hasManager && (
                          <option value="" disabled>Select Manager (Required)...</option>
                        )}
                        {teamMembers.map(m => (
                          <option key={m.id} value={m.name}>{m.name}</option>
                        ))}
                      </select>
                    </div>

                    {/* PROPERTY MASTER TURNOVER WORKFLOW TIMELINE */}
                    <div className="bg-amber-50/60 border border-amber-300 rounded-lg p-2.5 mb-3 flex flex-col gap-2">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-950 block">
                            ⛓️ Master Property Workflow Timeline (Applies to all rooms unless overridden below)
                          </span>
                          <span className="text-[10px] text-amber-800">
                            Stage 1 starts at checkout ({prop.turnover_manager || 'Manager'}). Stage 2+ assigns to each template's employee and halts if within 30 mins of same-day check-in ({prop.default_checkin_time || '15:00'}).
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <select
                            value={stageSelectByProp[prop.id] || templateChoices[0]}
                            onChange={(e) => setStageSelectByProp(prev => ({ ...prev, [prop.id]: e.target.value }))}
                            className="p-1 text-xs font-bold border border-amber-300 rounded bg-white"
                          >
                            {templateChoices.map(title => (
                              <option key={title} value={title}>{title}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => handleAddPropertyStage(prop)}
                            className="bg-amber-800 hover:bg-amber-900 text-white px-2.5 py-1 rounded text-[11px] font-bold shrink-0"
                          >
                            + Add Stage
                          </button>
                        </div>
                      </div>

                      {stages.length === 0 ? (
                        <p className="text-[11px] text-amber-900/70 italic">
                          No master workflow configured (rooms use their individual workflow or Check-Out Template).
                        </p>
                      ) : (
                        <div className="flex flex-col gap-1.5 pt-1">
                          {stages.map((st, idx) => {
                            const tplObj = findTemplateByLabel(st.templateTitle);
                            const tplAssignees = Array.isArray(tplObj?.assignees) && tplObj.assignees.length > 0
                              ? tplObj.assignees.join(', ')
                              : (prop.turnover_manager || 'Clean Manager');

                            return (
                              <div key={st.id || idx} className="bg-white border border-amber-200 rounded px-2.5 py-1.5 flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="bg-amber-900 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
                                    Stage {idx + 1}
                                  </span>
                                  <span className="font-bold text-gray-900">{st.templateTitle}</span>
                                  <span className="text-[10px] text-gray-500">
                                    → {idx === 0 ? `${prop.turnover_manager || 'Manager'} (Checkout)` : tplAssignees}
                                  </span>
                                </div>

                                <div className="flex items-center gap-2.5">
                                  {idx > 0 && (
                                    <label className="flex items-center gap-1 text-[10px] font-bold text-red-900 bg-red-50 border border-red-200 px-2 py-0.5 rounded cursor-pointer" title="Stop pipeline & DM Manager if completed within 30 mins of same-day check-in">
                                      <input
                                        type="checkbox"
                                        checked={Boolean(st.requiresRoomAccess)}
                                        onChange={() => handleToggleStageRoomAccess(prop, idx)}
                                        className="accent-red-600"
                                      />
                                      <span>🚪 Room Access (30m Cutoff)</span>
                                    </label>
                                  )}

                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={idx === 0}
                                      onClick={() => handleMovePropertyStage(prop, idx, -1)}
                                      className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 rounded text-[10px] font-bold disabled:opacity-30"
                                      title="Move Stage Up"
                                    >
                                      ↑
                                    </button>
                                    <button
                                      type="button"
                                      disabled={idx === stages.length - 1}
                                      onClick={() => handleMovePropertyStage(prop, idx, 1)}
                                      className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 rounded text-[10px] font-bold disabled:opacity-30"
                                      title="Move Stage Down"
                                    >
                                      ↓
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleRemovePropertyStage(prop, idx)}
                                      className="text-red-500 hover:text-red-700 font-bold px-1"
                                      title="Remove Stage"
                                    >
                                      ✕
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {childUnits.length === 0 ? (
                      <p className="text-gray-400 italic">No units added under {prop.name} yet.</p>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {childUnits.map(u => {
                          const isEditingThisUnit = editingUnitId === u.id;
                          const unitTags = getUnitBlueprints(u);
                          const unitStages = Array.isArray(u.workflow_stages) ? u.workflow_stages : [];
                          const isCustomWf = Boolean(u.use_custom_workflow);
                          const isWfExpanded = expandedUnitWorkflowId === u.id;

                          if (isEditingThisUnit) {
                            return (
                              <div key={u.id} className="flex flex-col gap-2 bg-blue-50/50 p-2.5 rounded border border-blue-300">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  <input
                                    type="text"
                                    value={editUnitName}
                                    onChange={(e) => setEditUnitName(e.target.value)}
                                    placeholder="Unit / Room Name"
                                    className="p-1.5 border border-gray-300 rounded bg-white font-bold"
                                  />
                                  <input
                                    type="url"
                                    value={editUnitIcal}
                                    onChange={(e) => setEditUnitIcal(e.target.value)}
                                    placeholder="Optional .ics iCal URL"
                                    className="p-1.5 border border-gray-300 rounded bg-white"
                                  />
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  <select
                                    value={editUnitTemplateTitle}
                                    onChange={(e) => setEditUnitTemplateTitle(e.target.value)}
                                    className="p-1.5 border border-purple-300 rounded bg-white font-bold text-purple-950"
                                  >
                                    {templateChoices.map(title => (
                                      <option key={title} value={title}>Check-Out: {title}</option>
                                    ))}
                                  </select>

                                  <select
                                    value={editUnitCheckinTemplateTitle}
                                    onChange={(e) => setEditUnitCheckinTemplateTitle(e.target.value)}
                                    className="p-1.5 border border-teal-300 rounded bg-white font-bold text-teal-950"
                                  >
                                    <option value="">Check-In: None</option>
                                    {templateChoices.map(title => (
                                      <option key={title} value={title}>Check-In: {title}</option>
                                    ))}
                                  </select>
                                </div>

                                {editUnitCheckinTemplateTitle && (
                                  <div className="bg-teal-50 border border-teal-200 rounded p-2 flex items-center justify-between gap-2 flex-wrap">
                                    <span className="text-[10px] font-bold text-teal-950 uppercase">
                                      ⏱️ Check-In Prep Lead Time (Before {prop.default_checkin_time || '15:00'}):
                                    </span>
                                    <select
                                      value={editUnitCheckinOffset}
                                      onChange={(e) => setEditUnitCheckinOffset(Number(e.target.value))}
                                      className="p-1 border border-teal-300 rounded bg-white font-bold text-teal-950 text-xs"
                                    >
                                      {CHECKIN_LEAD_TIME_OPTIONS.map(opt => (
                                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                                      ))}
                                    </select>
                                  </div>
                                )}

                                <div className="bg-white p-2 rounded border border-blue-200 flex flex-col gap-1.5">
                                  <div className="flex flex-wrap gap-1">
                                    {distinctBlueprints.filter(bp => !editUnitBlueprints.includes(bp)).map(bp => (
                                      <button
                                        key={bp}
                                        type="button"
                                        onClick={() => addEditUnitBlueprintTag(bp)}
                                        className="text-[10px] font-bold bg-gray-100 hover:bg-blue-100 text-blue-900 border border-gray-300 px-2 py-0.5 rounded"
                                      >
                                        + {bp}
                                      </button>
                                    ))}
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {editUnitBlueprints.map(tag => (
                                      <span key={tag} className="bg-blue-600 text-white px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1">
                                        {tag}
                                        <button type="button" onClick={() => removeEditUnitBlueprintTag(tag)} className="hover:text-red-200 font-bold">
                                          ✕
                                        </button>
                                      </span>
                                    ))}
                                    <input
                                      type="text"
                                      value={editBlueprintTagInput}
                                      onChange={(e) => setEditBlueprintTagInput(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          addEditUnitBlueprintTag(editBlueprintTagInput);
                                        }
                                      }}
                                      placeholder="Add tag & press Enter..."
                                      className="flex-1 min-w-[140px] p-1 text-xs border border-gray-300 rounded"
                                    />
                                  </div>
                                </div>

                                <div className="flex justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setEditingUnitId(null)}
                                    className="text-gray-500 font-bold hover:underline px-2"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveEditUnit(u)}
                                    className="bg-emerald-700 text-white px-3 py-1 rounded font-bold hover:bg-emerald-800"
                                  >
                                    Save Unit
                                  </button>
                                </div>
                              </div>
                            );
                          }

                          const activeOutLabel = isCustomWf
                            ? (unitStages.length > 0 ? `${unitStages[0].templateTitle} (Custom ${unitStages.length}-Stage)` : 'Custom Workflow (Empty)')
                            : (stages.length > 0 ? `${stages[0].templateTitle} (Master ${stages.length}-Stage)` : (u.default_template_title || 'Clean QC'));

                          return (
                            <div key={u.id} className="bg-gray-50 px-2.5 py-2 rounded border border-gray-200 flex flex-col gap-2">
                              <div className="flex justify-between items-center gap-2 flex-wrap">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-bold text-gray-800 mr-1">🚪 {u.unit_name}</span>
                                  {unitTags.map(tag => (
                                    <span key={tag} className="bg-blue-100 text-blue-900 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                      {tag}
                                    </span>
                                  ))}
                                  {u.ical_url && (
                                    <span className="bg-purple-100 text-purple-900 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                      📅 Out: {activeOutLabel}
                                    </span>
                                  )}
                                  {u.ical_url && u.sync_start_date && (
                                    <span className="bg-gray-200 text-gray-700 px-1.5 py-0.5 rounded text-[10px] font-semibold">
                                      From {u.sync_start_date}
                                    </span>
                                  )}
                                  {u.ical_url && u.checkin_template_title && (
                                    <span className="bg-teal-100 text-teal-900 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                      🛎️ In: {u.checkin_template_title} ({formatOffsetBadge(u.checkin_offset_minutes ?? 60)})
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => setExpandedUnitWorkflowId(isWfExpanded ? null : u.id)}
                                    className={`font-bold px-2 py-0.5 rounded border text-[10px] transition ${
                                      isCustomWf
                                        ? 'bg-amber-100 text-amber-950 border-amber-300'
                                        : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-100'
                                    }`}
                                  >
                                    ⛓️ {isCustomWf ? `Custom Timeline (${unitStages.length})` : 'Master Timeline'} {isWfExpanded ? '▲' : '▼'}
                                  </button>
                                  {u.ical_url && (
                                    <button
                                      type="button"
                                      disabled={isSyncingIcal}
                                      onClick={() => handleTriggerIcalSync(u.id)}
                                      className="text-purple-700 font-bold hover:underline"
                                    >
                                      Sync
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditUnit(u)}
                                    className="text-blue-600 font-bold hover:underline"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteUnit(u)}
                                    className="text-red-500 font-bold hover:underline"
                                  >
                                    Remove
                                  </button>
                                </div>
                              </div>

                              {/* PER-ROOM WORKFLOW TIMELINE OVERRIDE DRAWER */}
                              {isWfExpanded && (
                                <div className="bg-white border border-amber-200 rounded p-2.5 flex flex-col gap-2">
                                  <div className="flex items-center justify-between flex-wrap gap-2">
                                    <label className="flex items-center gap-2 text-xs font-bold text-gray-800 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={isCustomWf}
                                        onChange={() => handleToggleUnitCustomWorkflow(u, prop)}
                                        className="accent-amber-700 w-3.5 h-3.5"
                                      />
                                      <span>Override Property Master Timeline with an Individual Room Timeline</span>
                                    </label>

                                    {isCustomWf && (
                                      <div className="flex items-center gap-1.5">
                                        <select
                                          value={stageSelectByUnit[u.id] || templateChoices[0]}
                                          onChange={(e) => setStageSelectByUnit(prev => ({ ...prev, [u.id]: e.target.value }))}
                                          className="p-1 text-xs font-bold border border-amber-300 rounded bg-white"
                                        >
                                          {templateChoices.map(title => (
                                            <option key={title} value={title}>{title}</option>
                                          ))}
                                        </select>
                                        <button
                                          type="button"
                                          onClick={() => handleAddUnitStage(u)}
                                          className="bg-amber-800 hover:bg-amber-900 text-white px-2.5 py-1 rounded text-[10px] font-bold"
                                        >
                                          + Add Room Stage
                                        </button>
                                      </div>
                                    )}
                                  </div>

                                  {!isCustomWf ? (
                                    <p className="text-[11px] text-gray-500 italic">
                                      Currently inheriting {prop.name}'s Master Timeline ({stages.length} stage{stages.length === 1 ? '' : 's'}). Check the box above to customize stages specifically for {u.unit_name}.
                                    </p>
                                  ) : unitStages.length === 0 ? (
                                    <p className="text-[11px] text-amber-900/70 italic">
                                      No stages added for {u.unit_name} yet. Add Stage 1 above to start this room's custom sequence.
                                    </p>
                                  ) : (
                                    <div className="flex flex-col gap-1.5">
                                      {unitStages.map((st, idx) => {
                                        const tplObj = findTemplateByLabel(st.templateTitle);
                                        const tplAssignees = Array.isArray(tplObj?.assignees) && tplObj.assignees.length > 0
                                          ? tplObj.assignees.join(', ')
                                          : (prop.turnover_manager || 'Clean Manager');

                                        return (
                                          <div key={st.id || idx} className="bg-amber-50/50 border border-amber-200 rounded px-2.5 py-1.5 flex items-center justify-between gap-2 flex-wrap">
                                            <div className="flex items-center gap-2 flex-wrap">
                                              <span className="bg-amber-900 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
                                                Stage {idx + 1}
                                              </span>
                                              <span className="font-bold text-gray-900">{st.templateTitle}</span>
                                              <span className="text-[10px] text-gray-500">
                                                → {idx === 0 ? `${prop.turnover_manager || 'Manager'} (Checkout)` : tplAssignees}
                                              </span>
                                            </div>

                                            <div className="flex items-center gap-2">
                                              {idx > 0 && (
                                                <label className="flex items-center gap-1 text-[10px] font-bold text-red-900 bg-red-50 border border-red-200 px-2 py-0.5 rounded cursor-pointer">
                                                  <input
                                                    type="checkbox"
                                                    checked={Boolean(st.requiresRoomAccess)}
                                                    onChange={() => handleToggleUnitStageRoomAccess(u, idx)}
                                                    className="accent-red-600"
                                                  />
                                                  <span>🚪 Room Access (30m Cutoff)</span>
                                                </label>
                                              )}
                                              <button
                                                type="button"
                                                disabled={idx === 0}
                                                onClick={() => handleMoveUnitStage(u, idx, -1)}
                                                className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 rounded text-[10px] font-bold disabled:opacity-30"
                                              >
                                                ↑
                                              </button>
                                              <button
                                                type="button"
                                                disabled={idx === unitStages.length - 1}
                                                onClick={() => handleMoveUnitStage(u, idx, 1)}
                                                className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 rounded text-[10px] font-bold disabled:opacity-30"
                                              >
                                                ↓
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => handleRemoveUnitStage(u, idx)}
                                                className="text-red-500 hover:text-red-700 font-bold px-1"
                                              >
                                                ✕
                                              </button>
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}