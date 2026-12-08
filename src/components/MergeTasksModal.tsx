// src/components/MergeTasksModal.tsx
// @ts-nocheck
import React, { useState, useMemo } from 'react';

export default function MergeTasksModal({
  isOpen,
  onClose,
  activeTasks,
  onConfirmMerge
}) {
  const [selectedIds, setSelectedIds] = useState([]);
  const [mergedTitle, setMergedTitle] = useState('');
  const [search, setSearch] = useState('');
  const [isMerging, setIsMerging] = useState(false);

  const selectedTasks = useMemo(
    () => selectedIds.map(id => activeTasks.find(t => String(t.id) === String(id))).filter(Boolean),
    [selectedIds, activeTasks]
  );

  if (!isOpen) return null;

  const toggleSelect = (task) => {
    const idStr = String(task.id);
    if (selectedIds.includes(idStr)) {
      const next = selectedIds.filter(i => i !== idStr);
      setSelectedIds(next);
    } else {
      if (selectedIds.length >= 3) {
        return alert('You can merge up to 3 tasks at a time.');
      }
      const next = [...selectedIds, idStr];
      setSelectedIds(next);
      if (!mergedTitle.trim() && next.length === 1) {
        setMergedTitle(task.title || '');
      }
    }
  };

  const filteredTasks = activeTasks.filter(t => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (t.title || '').toLowerCase().includes(q) ||
      (t.company || '').toLowerCase().includes(q) ||
      (t.assignees || []).join(' ').toLowerCase().includes(q)
    );
  });

  // Preview combined stats
  const totalComments = selectedTasks.reduce((acc, t) => acc + (Array.isArray(t.comments) ? t.comments.length : 0), 0);
  const totalChecklist = selectedTasks.reduce((acc, t) => acc + (Array.isArray(t.checklist) ? t.checklist.length : 0), 0);
  const combinedAssignees = Array.from(
    new Set(selectedTasks.flatMap(t => (Array.isArray(t.assignees) ? t.assignees : [])))
  );

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (selectedTasks.length < 2) {
      return alert('Select 2 or 3 tasks to merge.');
    }
    if (!mergedTitle.trim()) {
      return alert('Enter a title for the newly merged task.');
    }

    setIsMerging(true);
    try {
      await onConfirmMerge(selectedTasks, mergedTitle.trim());
      setSelectedIds([]);
      setMergedTitle('');
      setSearch('');
      onClose();
    } finally {
      setIsMerging(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="bg-white rounded-xl border border-gray-300 shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        {/* HEADER */}
        <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between bg-[#F4F3ED]">
          <div>
            <h2 className="font-serif font-bold text-lg text-gray-900 flex items-center gap-2">
              <span>🔀</span> Merge Tasks (Up to 3)
            </h2>
            <p className="text-xs text-gray-600">
              Combines all comments, attached photos, checklists, assignees, and permissions into one task.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-500 hover:text-gray-900 font-bold text-sm px-2 py-1"
          >
            ✕
          </button>
        </div>

        {/* NEW TITLE INPUT + SELECTION SUMMARY */}
        <div className="p-4 border-b border-gray-200 bg-gray-50 flex flex-col gap-3">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-gray-700 mb-1">
              New Merged Task Title *
            </label>
            <input
              type="text"
              required
              value={mergedTitle}
              onChange={(e) => setMergedTitle(e.target.value)}
              placeholder="Enter the title for the combined task..."
              className="w-full p-2 text-xs font-bold border border-gray-300 rounded bg-white focus:outline-none focus:border-[#5B7049]"
            />
          </div>

          {selectedTasks.length > 0 && (
            <div className="bg-white border border-[#5B7049]/40 rounded-lg p-3 text-xs flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#5B7049]">
                  Selected: {selectedTasks.length} / 3 tasks
                </span>
                <span className="text-[11px] text-gray-500">
                  {totalComments} history entries • {totalChecklist} checklist items •{' '}
                  {combinedAssignees.length > 0 ? combinedAssignees.join(', ') : 'Unassigned'}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {selectedTasks.map((t, idx) => (
                  <span
                    key={t.id}
                    className="inline-flex items-center gap-1 bg-[#F4F3ED] border border-gray-300 px-2 py-0.5 rounded text-[11px] font-semibold"
                  >
                    <span>#{idx + 1}: {t.title}</span>
                    <button
                      type="button"
                      onClick={() => toggleSelect(t)}
                      className="text-gray-500 hover:text-red-600 font-bold ml-1"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="🔍 Filter active tasks to select..."
            className="w-full p-2 text-xs border border-gray-300 rounded bg-white"
          />
        </div>

        {/* TASK PICKER LIST */}
        <div className="p-4 overflow-y-auto flex-1 flex flex-col gap-2">
          {filteredTasks.map(task => {
            const isChecked = selectedIds.includes(String(task.id));
            const disabled = !isChecked && selectedIds.length >= 3;
            const photoCount = (task.comments || []).filter(c =>
              /https?:\/\/[^\s]+\.(jpg|jpeg|png|webp|gif)|\/task-proofs\//i.test(c)
            ).length;

            return (
              <div
                key={task.id}
                onClick={() => !disabled && toggleSelect(task)}
                className={`p-3 rounded-lg border transition flex items-center gap-3 cursor-pointer ${
                  isChecked
                    ? 'bg-[#F4F3ED] border-[#5B7049] ring-1 ring-[#5B7049]/40'
                    : disabled
                    ? 'bg-gray-50 border-gray-200 opacity-45 cursor-not-allowed'
                    : 'bg-white border-gray-200 hover:bg-gray-50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  disabled={disabled}
                  onChange={() => {}}
                  className="accent-[#5B7049] w-4 h-4 shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-xs text-gray-900 truncate">{task.title}</span>
                    {task.company && (
                      <span className="text-[10px] font-bold bg-gray-100 border border-gray-200 px-1.5 py-0.5 rounded text-gray-700">
                        {task.company}
                      </span>
                    )}
                    <span className="text-[10px] text-gray-500">{task.date}</span>
                  </div>
                  <div className="text-[11px] text-gray-500 flex flex-wrap gap-x-3 mt-0.5">
                    <span>Assignees: {(task.assignees || []).join(', ') || 'None'}</span>
                    <span>• {(task.comments || []).length} comment(s)</span>
                    {photoCount > 0 && <span>• 📸 {photoCount} photo(s)</span>}
                    {(task.checklist || []).length > 0 && (
                      <span>• ☑️ {task.checklist.length} checklist item(s)</span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* FOOTER */}
        <div className="px-5 py-3 border-t border-gray-200 bg-gray-50 flex items-center justify-between">
          <span className="text-[11px] text-gray-500">
            Original tasks move to the 30-day Trash bin as a safety backup.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-xs font-bold text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isMerging || selectedTasks.length < 2 || !mergedTitle.trim()}
              className="px-4 py-1.5 text-xs font-bold text-white bg-[#5B7049] hover:bg-[#465638] rounded shadow-sm disabled:opacity-40"
            >
              {isMerging ? 'Merging...' : `🔀 Merge ${selectedTasks.length} Tasks`}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}