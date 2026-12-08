// src/components/TrashBinModal.tsx
// @ts-nocheck
import React, { useState } from 'react';

const RETENTION_DAYS = 30;

function getDaysRemaining(deletedAt) {
  if (!deletedAt) return RETENTION_DAYS;
  const deletedMs = new Date(deletedAt).getTime();
  const expiresMs = deletedMs + RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const diffDays = Math.ceil((expiresMs - Date.now()) / (1000 * 60 * 60 * 24));
  return Math.max(0, diffDays);
}

export default function TrashBinModal({
  isOpen,
  onClose,
  trashedTasks,
  isAdmin,
  onRestoreTask,
  onPermanentDeleteTask,
  onEmptyExpiredTrash
}) {
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState(null);

  if (!isOpen) return null;

  const filtered = trashedTasks
    .filter(t => {
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        (t.title || '').toLowerCase().includes(q) ||
        (t.company || '').toLowerCase().includes(q) ||
        (t.deletedBy || '').toLowerCase().includes(q)
      );
    })
    .sort((a, b) => new Date(b.deletedAt || 0).getTime() - new Date(a.deletedAt || 0).getTime());

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl border border-gray-300 shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
        {/* HEADER */}
        <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between bg-[#F4F3ED]">
          <div>
            <h2 className="font-serif font-bold text-lg text-gray-900 flex items-center gap-2">
              <span>🗑️</span> Deleted Tasks (30-Day Recovery Bin)
            </h2>
            <p className="text-xs text-gray-600">
              Deleted tasks stay recoverable for 30 days before automatic permanent removal.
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

        {/* SEARCH & CLEANUP BAR */}
        <div className="px-5 py-3 border-b border-gray-200 flex flex-wrap items-center gap-2 bg-gray-50">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="🔍 Search deleted tasks by title, company, or user..."
            className="flex-1 min-w-[200px] p-2 text-xs border border-gray-300 rounded bg-white"
          />
          {isAdmin && trashedTasks.length > 0 && (
            <button
              type="button"
              onClick={onEmptyExpiredTrash}
              className="text-[11px] font-bold bg-white hover:bg-gray-100 text-gray-700 border border-gray-300 px-3 py-2 rounded"
            >
              🧹 Purge &gt;30d Now
            </button>
          )}
        </div>

        {/* LIST */}
        <div className="p-5 overflow-y-auto flex-1 flex flex-col gap-2.5">
          {filtered.length === 0 ? (
            <div className="text-center py-10 text-gray-400 text-xs italic">
              {search.trim()
                ? `No deleted tasks matching "${search}".`
                : 'Trash is empty. Deleted tasks will appear here for 30 days.'}
            </div>
          ) : (
            filtered.map(task => {
              const daysLeft = getDaysRemaining(task.deletedAt);
              const photoCount = (task.comments || []).filter(c =>
                /https?:\/\/[^\s]+\.(jpg|jpeg|png|webp|gif)|\/task-proofs\//i.test(c)
              ).length;

              return (
                <div
                  key={task.id}
                  className="p-3.5 rounded-lg border border-gray-200 bg-gray-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex flex-col gap-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-xs text-gray-900">{task.title}</span>
                      {task.company && (
                        <span className="text-[10px] font-bold bg-white border border-gray-300 text-gray-700 px-1.5 py-0.5 rounded">
                          {task.company}
                        </span>
                      )}
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          daysLeft <= 3
                            ? 'bg-red-100 text-red-800 border border-red-200'
                            : 'bg-amber-100 text-amber-900 border border-amber-200'
                        }`}
                      >
                        ⏳ {daysLeft} day{daysLeft === 1 ? '' : 's'} left
                      </span>
                    </div>

                    <div className="text-[11px] text-gray-500 flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>
                        Deleted {task.deletedAt ? new Date(task.deletedAt).toLocaleDateString() : 'recently'}
                        {task.deletedBy ? ` by ${task.deletedBy}` : ''}
                      </span>
                      <span>• {(task.comments || []).length} comment(s)</span>
                      {photoCount > 0 && <span>• 📸 {photoCount} photo(s)</span>}
                      {(task.checklist || []).length > 0 && (
                        <span>• ☑️ {task.checklist.length} checklist item(s)</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busyId === task.id}
                      onClick={async () => {
                        setBusyId(task.id);
                        await onRestoreTask(task);
                        setBusyId(null);
                      }}
                      className="bg-[#5B7049] hover:bg-[#465638] text-white px-3 py-1.5 rounded text-xs font-bold transition disabled:opacity-50"
                    >
                      ↩️ Restore
                    </button>

                    {isAdmin && (
                      <button
                        type="button"
                        disabled={busyId === task.id}
                        onClick={async () => {
                          if (!window.confirm(`Permanently delete "${task.title}"? This cannot be undone.`)) return;
                          setBusyId(task.id);
                          await onPermanentDeleteTask(task.id);
                          setBusyId(null);
                        }}
                        className="bg-white hover:bg-red-50 text-red-700 border border-red-200 px-2.5 py-1.5 rounded text-xs font-bold transition disabled:opacity-50"
                        title="Delete permanently right now"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}