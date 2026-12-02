// src/components/CompletionModal.tsx
// @ts-nocheck
import { useState, useRef } from 'react';
import { compressImage } from '../utils';
import { supabase } from '../supabaseClient';

export default function CompletionModal({
  completionPrompt,
  setCompletionPrompt,
  selectedTask,
  executeCompletion,
  teamMembers
}) {
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef(null);

  if (!completionPrompt) return null;

  const attachments = Array.isArray(completionPrompt.attachments) ? completionPrompt.attachments : [];

  const handleSubTaskFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    setIsUploading(true);
    try {
      const uploadedItems = [];
      for (let rawFile of files) {
        const isImage = rawFile.type.startsWith('image/');
        let fileToUpload = rawFile;

        if (isImage) {
          fileToUpload = await compressImage(rawFile, 1280, 1280, 0.7);
        }

        const fileExt = (fileToUpload.name || rawFile.name).split('.').pop() || 'jpg';
        const fileName = `subtask-${Date.now()}-${Math.random().toString(36).substring(2, 6)}.${fileExt}`;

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

      if (uploadedItems.length > 0) {
        setCompletionPrompt(prev => prev ? ({
          ...prev,
          attachments: [...(prev.attachments || []), ...uploadedItems]
        }) : null);
      }
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemoveAttachment = (idxToRemove) => {
    setCompletionPrompt(prev => prev ? ({
      ...prev,
      attachments: (prev.attachments || []).filter((_, idx) => idx !== idxToRemove)
    }) : null);
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-[60]" onMouseDown={() => !isUploading && setCompletionPrompt(null)}>
      <div className="bg-white max-w-md w-full max-h-[90vh] overflow-y-auto rounded-lg shadow-2xl p-6 border border-gray-300 flex flex-col gap-4 animate-fade-in" onMouseDown={(e) => e.stopPropagation()}>
        <div className="border-b pb-2">
          <span className="text-xs font-bold text-[#A9B1A6] uppercase tracking-wider">Complete Task Confirmation</span>
          <h3 className="text-xl font-serif font-bold text-gray-900 mt-0.5">{selectedTask?.title}</h3>
        </div>

        {!completionPrompt.showForm ? (
          <>
            <p className="text-sm text-gray-700 leading-relaxed">
              Is this task fully resolved, or do you need to branch a new sub task to address unexpected issues (e.g., ordering parts, rescheduling vendor)?
            </p>
            
            <div className="flex flex-col gap-2 mt-2">
              <button 
                onClick={() => executeCompletion(false)}
                className="bg-gray-100 text-gray-800 border border-gray-300 py-2.5 px-4 rounded text-sm font-bold hover:bg-gray-200 transition text-center">
                ✓ Mark Fully Complete & Close
              </button>

              <button 
                onClick={() => setCompletionPrompt({ ...completionPrompt, showForm: true })}
                className="bg-[#333333] text-white py-2.5 px-4 rounded text-sm font-bold hover:bg-black transition text-center">
                + Create Sub Task
              </button>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-3">
            <h4 className="font-bold text-sm text-gray-800">Sub Task Details</h4>
            
            <div>
              <label className="block text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1">Title</label>
              <input 
                type="text" 
                value={completionPrompt.title} 
                onChange={(e) => setCompletionPrompt({ ...completionPrompt, title: e.target.value })} 
                placeholder="Enter a title for the new sub task..."
                className="w-full p-2 text-sm border rounded bg-gray-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#A9B1A6]" />
            </div>

            <div>
              <label className="block text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1">Details / Notes</label>
              <textarea 
                rows={2}
                value={completionPrompt.desc} 
                onChange={(e) => setCompletionPrompt({ ...completionPrompt, desc: e.target.value })} 
                placeholder="Why is this sub task needed?"
                className="w-full p-2 text-sm border rounded bg-gray-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#A9B1A6]"></textarea>
            </div>

            <div className="flex gap-3">
              <div className="w-1/2">
                <label className="block text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1">Assigned To</label>
                <select 
                  value={completionPrompt.assignee} 
                  onChange={(e) => setCompletionPrompt({ ...completionPrompt, assignee: e.target.value })} 
                  className="w-full p-2 border rounded bg-white text-xs focus:outline-none">
                  {teamMembers.map(m => <option key={m.id} value={m.name}>{m.name}</option>)}
                </select>
              </div>

              <div className="w-1/2">
                <label className="block text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1">Schedule For</label>
                <input 
                  type="date" 
                  value={completionPrompt.targetDate} 
                  onChange={(e) => setCompletionPrompt({ ...completionPrompt, targetDate: e.target.value })} 
                  className="w-full p-1.5 text-sm border rounded bg-white focus:outline-none" />
              </div>
            </div>

            {/* SUB TASK ATTACHMENTS & COMPRESSED IMAGES */}
            <div
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (e.dataTransfer.files?.length) handleSubTaskFiles(e.dataTransfer.files);
              }}
              className={`p-3 rounded-lg border-2 border-dashed transition flex flex-col gap-2.5 ${
                isDragging
                  ? 'border-amber-600 bg-amber-100/70'
                  : 'border-amber-300 bg-amber-50/40'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) handleSubTaskFiles(e.target.files);
                }}
              />

              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-bold text-amber-950 flex items-center gap-1">
                    📎 Sub Task Attachments & Photos
                  </span>
                  <span className="text-[10px] text-gray-500 block">
                    {isUploading
                      ? '⏳ Compressing & uploading...'
                      : 'Upload or drag and drop images, PDFs, etc.'}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isUploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 px-3 py-1.5 rounded text-xs font-bold shrink-0 transition disabled:opacity-50"
                >
                  {isUploading ? 'Uploading...' : '+ Attach File'}
                </button>
              </div>

              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1 border-t border-amber-200/70">
                  {attachments.map((att, idx) => (
                    <div
                      key={`${att.url}-${idx}`}
                      className="relative bg-white border border-gray-300 rounded p-1.5 flex items-center gap-2 text-xs shadow-2xs max-w-full"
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
                      <span className="text-[11px] font-semibold text-gray-700 truncate max-w-[140px]">
                        {att.name}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveAttachment(idx)}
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

            <div className="flex gap-2 mt-2 pt-3 border-t">
              <button 
                type="button"
                disabled={isUploading}
                onClick={() => setCompletionPrompt(null)}
                className="w-1/3 bg-gray-100 text-gray-600 font-bold py-2 rounded text-xs hover:bg-gray-200 transition disabled:opacity-50">
                Cancel
              </button>
              <button 
                type="button"
                disabled={isUploading}
                onClick={() => executeCompletion(true)}
                className="w-2/3 bg-[#A9B1A6] text-white font-bold py-2 rounded text-xs hover:bg-gray-600 transition shadow-sm disabled:opacity-50">
                {isUploading ? 'Waiting for upload...' : 'Complete Original & Deploy'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}