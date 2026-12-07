// src/components/ReceiptScannerTool.tsx
// @ts-nocheck
import React, { useState, useEffect, useRef } from 'react';
import { supabase } from '../supabaseClient';
import { API_BASE_URL, compressImage, deleteStorageUrls } from '../utils';

export default function ReceiptScannerTool({
  userRole,
  currentUserName,
  masterCompanyList,
  companiesData
}) {
  const isAdmin = String(userRole || '').toLowerCase() === 'admin';

  // Only show companies enabled for Receipt Scanner
  const enabledCompanies = masterCompanyList.filter(compName => {
    const compObj = (companiesData || []).find(c => c.name === compName);
    return compObj ? compObj.receipts_enabled !== false : true;
  });

  const [selectedCompany, setSelectedCompany] = useState('');
  const [receipts, setReceipts] = useState([]);
  const [filterCompany, setFilterCompany] = useState('ALL');
  const [filterEmployee, setFilterEmployee] = useState('ALL');
  const [isLoadingLog, setIsLoadingLog] = useState(true);

  // Optional pre-fill overrides
  const [manualTotal, setManualTotal] = useState('');
  const [manualVendor, setManualVendor] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  // Admin Inline Edit State
  const [editingReceiptId, setEditingReceiptId] = useState(null);
  const [editCompany, setEditCompany] = useState('');
  const [editTotal, setEditTotal] = useState('');
  const [editVendor, setEditVendor] = useState('');
  const [editNote, setEditNote] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Non-blocking background queue
  const [queueJobs, setQueueJobs] = useState([]);
  const fileInputRef = useRef(null);

  useEffect(() => {
    if (selectedCompany && !enabledCompanies.includes(selectedCompany)) {
      setSelectedCompany('');
    }
  }, [enabledCompanies.join(',')]);

  const pruneExpiredReceiptPhotos = async (rows) => {
    const cutoffMs = Date.now() - 60 * 24 * 60 * 60 * 1000;
    const expiredWithPhotos = (rows || []).filter(r => {
      if (!r.image_url) return false;
      const createdMs = r.created_at ? new Date(r.created_at).getTime() : 0;
      return createdMs > 0 && createdMs < cutoffMs;
    });

    if (expiredWithPhotos.length === 0) return;

    const urlsToDelete = expiredWithPhotos.map(r => r.image_url);
    const idsToClear = expiredWithPhotos.map(r => r.id);

    await deleteStorageUrls(urlsToDelete);
    await supabase.from('receipts').update({ image_url: '' }).in('id', idsToClear);

    setReceipts(prev =>
      prev.map(r => (idsToClear.includes(r.id) ? { ...r, image_url: '' } : r))
    );
  };

  const fetchReceipts = async () => {
    setIsLoadingLog(true);
    try {
      let query = supabase
        .from('receipts')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(200);

      if (!isAdmin && currentUserName) {
        query = query.eq('uploaded_by', currentUserName);
      }

      const { data, error } = await query;
      if (!error && data) {
        setReceipts(data);
        pruneExpiredReceiptPhotos(data).catch(() => {});
      }
    } finally {
      setIsLoadingLog(false);
    }
  };

  useEffect(() => {
    fetchReceipts();
  }, [userRole, currentUserName]);

  const selectedCompObj = (companiesData || []).find(c => c.name === selectedCompany);
  const targetChannelId = (selectedCompObj?.receipts_slack_channel_id || '').trim();

  const handleReceiptFilesQueued = async (fileList) => {
    const files = Array.from(fileList || []).filter(f => f && f.type.startsWith('image/'));
    if (files.length === 0) {
      return alert('Please capture or drop an image file of the receipt.');
    }

    if (!selectedCompany) return alert('Please select a company first.');
    if (!targetChannelId) {
      return alert(
        `No Receipts Slack Channel ID is configured for "${selectedCompany}".\n\nGo to Settings → Company Management and save the Slack Channel ID for ${selectedCompany} first.`
      );
    }

    const snapCompany = selectedCompany;
    const snapChannelId = targetChannelId;
    const snapTotal = manualTotal.trim();
    const snapVendor = manualVendor.trim();
    const snapNote = manualNote.trim();
    const snapUser = currentUserName || 'Team Member';

    setManualTotal('');
    setManualVendor('');
    setManualNote('');
    if (fileInputRef.current) fileInputRef.current.value = '';

    for (const rawFile of files) {
      const jobId = `job-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      setQueueJobs(prev => [
        { id: jobId, company: snapCompany, status: 'processing', label: 'Compressing & posting to Slack in background...' },
        ...prev
      ]);

      (async () => {
        try {
          const compressed = await compressImage(rawFile, 1280, 1280, 0.72);
          const ext = (compressed.name?.split('.').pop() || 'jpg').toLowerCase();
          const safeName = `receipt-${Date.now()}-${Math.random().toString(36).substring(2, 5)}.${ext}`;
          const storagePath = `receipts/${safeName}`;

          const { error: upErr } = await supabase.storage
            .from('task-proofs')
            .upload(storagePath, compressed, { contentType: compressed.type || 'image/jpeg' });

          if (upErr) throw new Error(`Storage upload failed: ${upErr.message}`);

          const { data: pub } = supabase.storage.from('task-proofs').getPublicUrl(storagePath);
          const publicUrl = pub?.publicUrl;

          const bodyStr = JSON.stringify({
            company: snapCompany,
            channelId: snapChannelId,
            imageUrl: publicUrl,
            filename: safeName,
            uploadedBy: snapUser,
            manualTotal: snapTotal,
            manualVendor: snapVendor,
            manualNote: snapNote
          });

          let res;
          try {
            res = await fetch(`${API_BASE_URL}/api/receipt-scanner`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: bodyStr
            });
            if (res.status === 404) throw new Error('Primary 404');
          } catch {
            res = await fetch('/api/receipt-scanner', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: bodyStr
            });
          }

          const rawText = await res.text();
          let data;
          try {
            data = JSON.parse(rawText);
          } catch {
            throw new Error(`Server returned HTTP ${res.status}`);
          }

          if (!res.ok) throw new Error(data.error || 'Receipt background upload failed.');

          if (data.receipt) {
            setReceipts(prev => [data.receipt, ...prev]);
          }

          setQueueJobs(prev =>
            prev.map(j =>
              j.id === jobId
                ? { ...j, status: 'done', label: `✓ Posted: ${data.caption}` }
                : j
            )
          );

          setTimeout(() => {
            setQueueJobs(prev => prev.filter(j => j.id !== jobId));
          }, 6000);
        } catch (err) {
          setQueueJobs(prev =>
            prev.map(j =>
              j.id === jobId
                ? { ...j, status: 'error', label: `⚠️ Failed (${snapCompany}): ${err.message}` }
                : j
            )
          );
        }
      })();
    }
  };

  // Admin Edit & Delete Handlers
  const handleStartEditReceipt = (r) => {
    setEditingReceiptId(r.id);
    setEditCompany(r.company || enabledCompanies[0] || '');
    setEditTotal(String(r.total_amount || ''));
    setEditVendor(r.vendor || '');
    setEditNote(r.item_note || '');
  };

  const handleSaveEditReceipt = async (receiptId) => {
    const cleanTotal = editTotal.trim().replace(/[^0-9.]/g, '');
    if (!cleanTotal || !editVendor.trim()) {
      return alert('Total amount and Store / Vendor are required.');
    }

    setIsSavingEdit(true);
    try {
      const updates = {
        company: editCompany,
        total_amount: cleanTotal,
        vendor: editVendor.trim(),
        item_note: editNote.trim()
      };

      const { error } = await supabase
        .from('receipts')
        .update(updates)
        .eq('id', receiptId);

      if (error) throw error;

      setReceipts(prev =>
        prev.map(r => (r.id === receiptId ? { ...r, ...updates } : r))
      );
      setEditingReceiptId(null);
    } catch (err) {
      alert(`Error updating receipt: ${err.message}`);
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleDeleteReceipt = async (r) => {
    if (!window.confirm(`Delete receipt "$${r.total_amount} — ${r.vendor}" from the log?`)) return;

    if (r.image_url) {
      await deleteStorageUrls([r.image_url]).catch(() => {});
    }
    const { error } = await supabase.from('receipts').delete().eq('id', r.id);
    if (error) {
      alert(`Error deleting receipt: ${error.message}`);
      return;
    }
    setReceipts(prev => prev.filter(item => item.id !== r.id));
    if (editingReceiptId === r.id) setEditingReceiptId(null);
  };

  const distinctUploaders = [...new Set(receipts.map(r => r.uploaded_by).filter(Boolean))];
  const filterCompanyOptions = [...new Set([...enabledCompanies, ...receipts.map(r => r.company).filter(Boolean)])];

  const filteredReceipts = receipts.filter(r => {
    const compMatch = filterCompany === 'ALL' || r.company === filterCompany;
    const empMatch = filterEmployee === 'ALL' || r.uploaded_by === filterEmployee;
    return compMatch && empMatch;
  });

  const filteredTotalSpend = filteredReceipts.reduce((sum, r) => {
    const val = parseFloat(String(r.total_amount || '0').replace(/[^0-9.]/g, ''));
    return sum + (isNaN(val) ? 0 : val);
  }, 0);

  const handleExportCsv = () => {
    if (filteredReceipts.length === 0) return alert('No receipts to export.');

    const header = ['Date', 'Company', 'Employee', 'Total', 'Store/Vendor', 'Item/Note', 'Photo URL'];
    const csvLines = [
      header.join(','),
      ...filteredReceipts.map(r => {
        const dt = r.created_at ? new Date(r.created_at).toLocaleDateString('en-US') : '';
        const esc = (v) => `"${String(v || '').replace(/"/g, '""')}"`;
        return [
          esc(dt),
          esc(r.company),
          esc(r.uploaded_by),
          esc(r.total_amount),
          esc(r.vendor),
          esc(r.item_note),
          esc(r.image_url || 'Archived (>60d)')
        ].join(',');
      })
    ];

    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tasky-receipts-${filterCompany.toLowerCase()}-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* LEFT COLUMN: INSTANT CAPTURE & BACKGROUND QUEUE */}
      <div className="lg:col-span-5 bg-white p-5 rounded-lg border border-gray-200 shadow-xs flex flex-col gap-4">
        <div className="border-b border-gray-100 pb-2.5">
          <h3 className="font-bold text-sm text-gray-900 flex items-center gap-1.5">
            <span>🧾</span> Instant Receipt-to-Slack Uploader
          </h3>
          <p className="text-[11px] text-gray-500 mt-0.5">
            Pick a company and snap/drop your receipt. Gemini reads it and posts to Slack in the background with your name attached—and pings you if anything fails.
          </p>
        </div>

        {/* COMPANY SELECTOR */}
        <div className="flex flex-col gap-1">
          <div className="flex justify-between items-center">
            <label className="text-xs font-bold text-gray-700">Company</label>
            {selectedCompany && (
              targetChannelId ? (
                <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                  ✓ Slack Channel Ready
                </span>
              ) : (
                <span className="text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-300 px-2 py-0.5 rounded">
                  ⚠️ Set Channel in Settings
                </span>
              )
            )}
          </div>
          {enabledCompanies.length === 0 ? (
            <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded p-2">
              No companies are enabled for the Receipt Scanner. Enable at least one company in <strong>Settings → Company Management</strong>.
            </p>
          ) : (
            <select
              value={selectedCompany}
              onChange={(e) => setSelectedCompany(e.target.value)}
              className={`w-full p-2 text-xs font-bold border rounded bg-white ${
                !selectedCompany ? 'border-amber-400 text-gray-500' : 'border-gray-300 text-gray-900'
              }`}
            >
              <option value="">Select a company...</option>
              {enabledCompanies.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          )}
        </div>

       {/* 1-TAP CAMERA / DROPZONE */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (selectedCompany) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (!selectedCompany) return alert('Please select a company first.');
            if (e.dataTransfer.files?.length) handleReceiptFilesQueued(e.dataTransfer.files);
          }}
          onClick={() => {
            if (!selectedCompany) return alert('Please select a company first.');
            fileInputRef.current?.click();
          }}
          className={`p-5 rounded-lg border-2 border-dashed transition text-center flex flex-col items-center gap-1.5 ${
            !selectedCompany
              ? 'border-gray-200 bg-gray-100 opacity-60 cursor-not-allowed'
              : isDragging
              ? 'border-blue-500 bg-blue-50 cursor-pointer'
              : 'border-[#5B7049]/50 bg-[#F4F3ED]/60 hover:bg-[#F4F3ED] cursor-pointer'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            capture="environment"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) handleReceiptFilesQueued(e.target.files);
            }}
          />

          <span className="text-3xl">📸</span>
          <span className="text-xs font-bold text-gray-900">
            {selectedCompany
              ? `Tap to Snap or Drop Receipt(s) for ${selectedCompany}`
              : 'Select a Company Above to Unlock Receipt Uploader'}
          </span>
          <span className="text-[10px] text-gray-500">
            Auto-compressed • AI scans & posts to Slack in background • Photos auto-clean after 60 days
          </span>
        </div>

        {/* LIVE BACKGROUND QUEUE STATUS */}
        {queueJobs.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {queueJobs.map(job => (
              <div
                key={job.id}
                className={`px-3 py-2 rounded border text-xs font-semibold flex items-center justify-between gap-2 ${
                  job.status === 'done'
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : job.status === 'error'
                    ? 'bg-red-50 border-red-300 text-red-900'
                    : 'bg-blue-50 border-blue-200 text-blue-900'
                }`}
              >
                <span className="truncate">
                  {job.status === 'processing' && '⏳ '}
                  {job.label}
                </span>
                {job.status !== 'processing' && (
                  <button
                    type="button"
                    onClick={() => setQueueJobs(prev => prev.filter(j => j.id !== job.id))}
                    className="text-[10px] font-bold opacity-70 hover:opacity-100 shrink-0"
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* OPTIONAL PRE-FILL OVERRIDES */}
        <details className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-xs">
          <summary className="font-bold text-gray-700 cursor-pointer select-none">
            ✏️ Optional: Pre-fill Total / Store / Item before snapping
          </summary>
          <p className="text-[10px] text-gray-500 mt-1 mb-2.5">
            Leave blank for automatic AI reading, or fill in any field to override Gemini.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="text"
              value={manualTotal}
              onChange={(e) => setManualTotal(e.target.value)}
              placeholder="Total ($) e.g. 15.00"
              className="p-2 border border-gray-300 rounded bg-white font-bold"
            />
            <input
              type="text"
              value={manualVendor}
              onChange={(e) => setManualVendor(e.target.value)}
              placeholder="Store e.g. Ace Hardware"
              className="p-2 border border-gray-300 rounded bg-white font-bold"
            />
            <input
              type="text"
              value={manualNote}
              onChange={(e) => setManualNote(e.target.value)}
              placeholder="Item / Note e.g. Caulking"
              className="sm:col-span-2 p-2 border border-gray-300 rounded bg-white"
            />
          </div>
        </details>
      </div>

      {/* RIGHT COLUMN: SPENDING TRACKER, FILTERS & RECEIPT LOG */}
      <div className="lg:col-span-7 bg-white p-5 rounded-lg border border-gray-200 shadow-xs flex flex-col gap-3">
        <div className="flex flex-wrap justify-between items-center gap-2 border-b border-gray-200 pb-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-bold text-sm text-gray-900">
                Uploaded Receipts ({filteredReceipts.length})
              </h3>
              <span className="bg-emerald-100 text-emerald-900 border border-emerald-300 px-2.5 py-0.5 rounded-full text-xs font-bold">
                Total Spend: ${filteredTotalSpend.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            </div>
            <p className="text-[11px] text-gray-500 mt-0.5">
              Filter by company or employee to track expenses. Images auto-delete after 60 days (archived in Slack).
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={filterCompany}
              onChange={(e) => setFilterCompany(e.target.value)}
              className="p-1.5 text-xs font-bold border border-gray-300 rounded bg-white"
            >
              <option value="ALL">All Companies</option>
              {filterCompanyOptions.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>

            <select
              value={filterEmployee}
              onChange={(e) => setFilterEmployee(e.target.value)}
              className="p-1.5 text-xs font-bold border border-gray-300 rounded bg-white"
            >
              <option value="ALL">All Employees</option>
              {distinctUploaders.map(emp => (
                <option key={emp} value={emp}>{emp}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleExportCsv}
              className="bg-gray-100 hover:bg-gray-200 text-gray-800 border border-gray-300 px-3 py-1.5 rounded text-xs font-bold transition"
            >
              📥 Export CSV
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto max-h-[520px] flex flex-col gap-2">
          {isLoadingLog ? (
            <p className="text-xs text-gray-400 italic text-center py-8">Loading receipt log...</p>
          ) : filteredReceipts.length === 0 ? (
            <p className="text-xs text-gray-400 italic text-center py-8">
              No receipts match the current filters.
            </p>
          ) : (
            filteredReceipts.map(r => {
              const isEditingThis = editingReceiptId === r.id;

              if (isEditingThis && isAdmin) {
                return (
                  <div
                    key={r.id}
                    className="p-3 rounded-lg bg-blue-50/60 border border-blue-300 text-xs flex flex-col gap-2"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <select
                        value={editCompany}
                        onChange={(e) => setEditCompany(e.target.value)}
                        className="p-1.5 border border-gray-300 rounded bg-white font-bold"
                      >
                        {filterCompanyOptions.map(c => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={editTotal}
                        onChange={(e) => setEditTotal(e.target.value)}
                        placeholder="Total ($)"
                        className="p-1.5 border border-gray-300 rounded bg-white font-bold"
                      />
                      <input
                        type="text"
                        value={editVendor}
                        onChange={(e) => setEditVendor(e.target.value)}
                        placeholder="Store / Vendor"
                        className="p-1.5 border border-gray-300 rounded bg-white font-bold"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <input
                        type="text"
                        value={editNote}
                        onChange={(e) => setEditNote(e.target.value)}
                        placeholder="Item / Description (optional)"
                        className="flex-1 min-w-[160px] p-1.5 border border-gray-300 rounded bg-white"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingReceiptId(null)}
                          className="text-gray-500 font-bold hover:underline px-2"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isSavingEdit}
                          onClick={() => handleSaveEditReceipt(r.id)}
                          className="bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1 rounded font-bold"
                        >
                          {isSavingEdit ? 'Saving...' : 'Save Changes'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={r.id}
                  className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-gray-50 border border-gray-200 text-xs"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {r.image_url ? (
                      <a href={r.image_url} target="_blank" rel="noopener noreferrer" className="shrink-0">
                        <img
                          src={r.image_url}
                          alt={r.vendor}
                          className="w-11 h-11 rounded object-cover border border-gray-300 hover:opacity-85 transition"
                        />
                      </a>
                    ) : (
                      <div
                        title="Photo archived in Slack after 60 days"
                        className="w-11 h-11 rounded bg-gray-200/70 border border-gray-300 flex items-center justify-center text-[9px] font-bold text-gray-500 text-center shrink-0 p-1"
                      >
                        In Slack
                      </div>
                    )}

                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-gray-900">
                          ${r.total_amount} — {r.vendor}
                        </span>
                        <span className="text-[10px] font-bold bg-gray-200 text-gray-700 px-1.5 py-0.5 rounded">
                          {r.company}
                        </span>
                        <span className="text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200 px-1.5 py-0.5 rounded">
                          👤 {r.uploaded_by}
                        </span>
                      </div>
                      <div className="text-[11px] text-gray-500 truncate mt-0.5">
                        {r.item_note ? `${r.item_note} • ` : ''}
                        {r.created_at
                          ? new Date(r.created_at).toLocaleDateString('en-US', {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric'
                            })
                          : ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    {r.image_url ? (
                      <a
                        href={r.image_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] font-bold text-blue-600 hover:underline"
                      >
                        View Photo ↗
                      </a>
                    ) : (
                      <span className="text-[10px] text-gray-400 italic">In Slack</span>
                    )}

                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleStartEditReceipt(r)}
                          className="text-[11px] font-bold text-gray-600 hover:text-blue-700 hover:underline"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteReceipt(r)}
                          className="text-[11px] font-bold text-red-500 hover:text-red-700 hover:underline"
                        >
                          Delete
                        </button>
                      </>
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