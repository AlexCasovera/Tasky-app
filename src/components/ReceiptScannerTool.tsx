// src/components/ReceiptScannerTool.tsx
// @ts-nocheck
import React, { useState, useEffect, useRef } from 'react';
import { supabase } from '../supabaseClient';
import { API_BASE_URL, compressImage } from '../utils';

export default function ReceiptScannerTool({
  userRole,
  currentUserName,
  masterCompanyList,
  companiesData
}) {
  const [selectedCompany, setSelectedCompany] = useState(() => masterCompanyList[0] || '');
  const [receipts, setReceipts] = useState([]);
  const [filterCompany, setFilterCompany] = useState('ALL');
  const [isLoadingLog, setIsLoadingLog] = useState(true);

  // Active Scan & Review State
  const [imageUrl, setImageUrl] = useState('');
  const [filename, setFilename] = useState('receipt.jpg');
  const [totalAmount, setTotalAmount] = useState('');
  const [vendor, setVendor] = useState('');
  const [itemNote, setItemNote] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [isUploadingToSlack, setIsUploadingToSlack] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef(null);

  const isAdmin = String(userRole || '').toLowerCase() === 'admin';

  useEffect(() => {
    if (!selectedCompany && masterCompanyList.length > 0) {
      setSelectedCompany(masterCompanyList[0]);
    }
  }, [masterCompanyList]);

  const fetchReceipts = async () => {
    setIsLoadingLog(true);
    try {
      let query = supabase
        .from('receipts')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);

      if (!isAdmin && currentUserName) {
        query = query.eq('uploaded_by', currentUserName);
      }

      const { data, error } = await query;
      if (!error && data) setReceipts(data);
    } finally {
      setIsLoadingLog(false);
    }
  };

  useEffect(() => {
    fetchReceipts();
  }, [userRole, currentUserName]);

  const selectedCompObj = (companiesData || []).find(c => c.name === selectedCompany);
  const targetChannelId = (selectedCompObj?.receipts_slack_channel_id || '').trim();

  const formattedCaption = (() => {
    const cleanTotal = totalAmount.trim().replace(/^\$/, '');
    const parts = [];
    if (cleanTotal) parts.push(`$${cleanTotal}`);
    if (vendor.trim()) parts.push(vendor.trim());
    if (itemNote.trim()) parts.push(itemNote.trim());
    return parts.join(' - ');
  })();

  const handleReceiptFileSelected = async (rawFile) => {
    if (!rawFile || !rawFile.type.startsWith('image/')) {
      return alert('Please capture or drop an image file of the receipt.');
    }

    setIsScanning(true);
    setTotalAmount('');
    setVendor('');
    setItemNote('');

    try {
      const compressed = await compressImage(rawFile, 1400, 1400, 0.8);
      const ext = (compressed.name?.split('.').pop() || 'jpg').toLowerCase();
      const safeName = `receipt-${Date.now()}.${ext}`;
      const storagePath = `receipts/${safeName}`;

      const { error: upErr } = await supabase.storage
        .from('task-proofs')
        .upload(storagePath, compressed, { contentType: compressed.type || 'image/jpeg' });

      if (upErr) throw new Error(`Photo upload failed: ${upErr.message}`);

      const { data: pub } = supabase.storage.from('task-proofs').getPublicUrl(storagePath);
      const publicUrl = pub?.publicUrl;

      setImageUrl(publicUrl);
      setFilename(safeName);

      // Call Gemini to extract Total, Store, and Item Note
      const payload = JSON.stringify({ mode: 'scan', imageUrl: publicUrl });
      let res;
      try {
        res = await fetch(`${API_BASE_URL}/api/receipt-scanner`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload
        });
        if (res.status === 404) throw new Error('Primary 404');
      } catch {
        res = await fetch('/api/receipt-scanner', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload
        });
      }

      const rawText = await res.text();
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`Server returned HTTP ${res.status}`);
      }

      if (!res.ok) throw new Error(data.error || 'Receipt scan failed.');

      setTotalAmount(data.total || '');
      setVendor(data.vendor || '');
      setItemNote(data.itemNote || '');
    } catch (err) {
      alert(`Receipt Scan Error: ${err.message}`);
    } finally {
      setIsScanning(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSendToSlack = async () => {
    if (!selectedCompany) return alert('Please select a company.');
    if (!targetChannelId) {
      return alert(
        `No Receipts Slack Channel ID is configured for "${selectedCompany}".\n\nGo to Settings → Company Management and save the Slack Channel ID for ${selectedCompany} first.`
      );
    }
    if (!imageUrl) return alert('Please snap or upload a receipt photo first.');
    if (!totalAmount.trim() || !vendor.trim()) {
      return alert('Please enter both the Total Cost and Store / Vendor before posting.');
    }

    setIsUploadingToSlack(true);
    try {
      const payload = JSON.stringify({
        mode: 'upload',
        channelId: targetChannelId,
        caption: formattedCaption,
        imageUrl,
        filename
      });

      let res;
      try {
        res = await fetch(`${API_BASE_URL}/api/receipt-scanner`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload
        });
        if (res.status === 404) throw new Error('Primary 404');
      } catch {
        res = await fetch('/api/receipt-scanner', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload
        });
      }

      const rawText = await res.text();
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`Server returned HTTP ${res.status}`);
      }

      if (!res.ok) throw new Error(data.error || 'Slack upload failed.');

      const newRecord = {
        id: `rcpt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        company: selectedCompany,
        total_amount: totalAmount.trim().replace(/^\$/, ''),
        vendor: vendor.trim(),
        item_note: itemNote.trim(),
        image_url: imageUrl,
        uploaded_by: currentUserName || 'Team Member',
        slack_channel_id: targetChannelId
      };

      await supabase.from('receipts').insert(newRecord);

      setReceipts(prev => [{ ...newRecord, created_at: new Date().toISOString() }, ...prev]);
      setImageUrl('');
      setTotalAmount('');
      setVendor('');
      setItemNote('');
      alert(`✓ Receipt posted to ${selectedCompany}'s Slack channel!\n\n${formattedCaption}`);
    } catch (err) {
      alert(`Upload Error: ${err.message}`);
    } finally {
      setIsUploadingToSlack(false);
    }
  };

  const handleExportCsv = () => {
    const rows = filteredReceipts;
    if (rows.length === 0) return alert('No receipts to export.');

    const header = ['Date', 'Company', 'Total', 'Store/Vendor', 'Item/Note', 'Uploaded By', 'Photo URL'];
    const csvLines = [
      header.join(','),
      ...rows.map(r => {
        const dt = r.created_at ? new Date(r.created_at).toLocaleDateString('en-US') : '';
        const esc = (v) => `"${String(v || '').replace(/"/g, '""')}"`;
        return [
          esc(dt),
          esc(r.company),
          esc(r.total_amount),
          esc(r.vendor),
          esc(r.item_note),
          esc(r.uploaded_by),
          esc(r.image_url)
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

  const filteredReceipts =
    filterCompany === 'ALL' ? receipts : receipts.filter(r => r.company === filterCompany);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* LEFT COLUMN: CAPTURE & REVIEW CARD */}
      <div className="lg:col-span-5 bg-white p-5 rounded-lg border border-gray-200 shadow-xs flex flex-col gap-4">
        <div className="border-b border-gray-100 pb-2.5">
          <h3 className="font-bold text-sm text-gray-900 flex items-center gap-1.5">
            <span>🧾</span> Snap & Post Receipt to Slack
          </h3>
          <p className="text-[11px] text-gray-500 mt-0.5">
            Select the company, snap a receipt photo, verify Gemini's readout, and post straight to that company's Slack channel.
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
          <select
            value={selectedCompany}
            onChange={(e) => setSelectedCompany(e.target.value)}
            className="w-full p-2 text-xs font-bold border border-gray-300 rounded bg-white"
          >
            {masterCompanyList.map(c => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>

        {/* PHOTO DROPZONE / CAMERA CAPTURE */}
        <div
          onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer.files?.[0]) handleReceiptFileSelected(e.dataTransfer.files[0]);
          }}
          onClick={() => !isScanning && fileInputRef.current?.click()}
          className={`p-4 rounded-lg border-2 border-dashed cursor-pointer transition text-center flex flex-col items-center gap-2 ${
            isDragging
              ? 'border-blue-500 bg-blue-50'
              : imageUrl
              ? 'border-emerald-300 bg-emerald-50/40'
              : 'border-gray-300 bg-gray-50 hover:border-gray-400'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.[0]) handleReceiptFileSelected(e.target.files[0]);
            }}
          />

          {isScanning ? (
            <div className="py-4 flex flex-col items-center gap-2">
              <span className="text-2xl animate-pulse">✨</span>
              <span className="text-xs font-bold text-blue-900">Gemini is reading the receipt...</span>
            </div>
          ) : imageUrl ? (
            <div className="flex flex-col items-center gap-2 w-full">
              <img
                src={imageUrl}
                alt="Scanned Receipt"
                className="max-h-48 rounded border border-gray-300 object-contain shadow-xs"
              />
              <span className="text-[11px] font-bold text-emerald-800">
                ✓ Photo attached (Click or drop to replace)
              </span>
            </div>
          ) : (
            <div className="py-3 flex flex-col items-center gap-1">
              <span className="text-2xl">📸</span>
              <span className="text-xs font-bold text-gray-800">Tap to Take Photo or Drop Receipt Here</span>
              <span className="text-[10px] text-gray-500">Auto-compressed & scanned by Gemini</span>
            </div>
          )}
        </div>

        {/* EDITABLE EXTRACTED FIELDS */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <div>
            <label className="block text-[10px] font-bold uppercase text-gray-600 mb-1">Total Cost ($)</label>
            <input
              type="text"
              value={totalAmount}
              onChange={(e) => setTotalAmount(e.target.value)}
              placeholder="e.g. 15.00"
              className="w-full p-2 border border-gray-300 rounded bg-white font-bold"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-gray-600 mb-1">Store / Vendor</label>
            <input
              type="text"
              value={vendor}
              onChange={(e) => setVendor(e.target.value)}
              placeholder="e.g. Ace Hardware"
              className="w-full p-2 border border-gray-300 rounded bg-white font-bold"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[10px] font-bold uppercase text-gray-600 mb-1">
              Item / Description <span className="font-normal text-gray-400">(Optional)</span>
            </label>
            <input
              type="text"
              value={itemNote}
              onChange={(e) => setItemNote(e.target.value)}
              placeholder="e.g. Caulking"
              className="w-full p-2 border border-gray-300 rounded bg-white"
            />
          </div>
        </div>

        {/* LIVE SLACK PREVIEW */}
        {formattedCaption && (
          <div className="bg-[#F4F3ED] p-2.5 rounded border border-gray-300 text-xs flex flex-col gap-0.5">
            <span className="text-[10px] font-bold uppercase text-gray-500">Slack Message Preview:</span>
            <span className="font-bold text-gray-900">{formattedCaption}</span>
          </div>
        )}

        <button
          type="button"
          disabled={isScanning || isUploadingToSlack || !imageUrl}
          onClick={handleSendToSlack}
          className="w-full bg-[#5B7049] hover:bg-[#465638] text-white py-2.5 rounded-lg text-xs font-bold shadow-sm transition disabled:opacity-40"
        >
          {isUploadingToSlack ? '⏳ Uploading Photo to Slack...' : `🚀 Post Receipt to ${selectedCompany || 'Company'} Slack`}
        </button>
      </div>

      {/* RIGHT COLUMN: RECEIPT LOG & CSV EXPORT */}
      <div className="lg:col-span-7 bg-white p-5 rounded-lg border border-gray-200 shadow-xs flex flex-col gap-3">
        <div className="flex flex-wrap justify-between items-center gap-2 border-b border-gray-200 pb-3">
          <div>
            <h3 className="font-bold text-sm text-gray-900">Recent Uploaded Receipts ({filteredReceipts.length})</h3>
            <p className="text-[11px] text-gray-500">Automatically logged every time a receipt is posted to Slack.</p>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={filterCompany}
              onChange={(e) => setFilterCompany(e.target.value)}
              className="p-1.5 text-xs font-bold border border-gray-300 rounded bg-white"
            >
              <option value="ALL">All Companies</option>
              {masterCompanyList.map(c => (
                <option key={c} value={c}>{c}</option>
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
              No receipts uploaded yet. Snap a receipt on the left to post it to Slack.
            </p>
          ) : (
            filteredReceipts.map(r => (
              <div
                key={r.id}
                className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-gray-50 border border-gray-200 text-xs"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <a href={r.image_url} target="_blank" rel="noopener noreferrer" className="shrink-0">
                    <img
                      src={r.image_url}
                      alt={r.vendor}
                      className="w-11 h-11 rounded object-cover border border-gray-300 hover:opacity-85 transition"
                    />
                  </a>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-gray-900">
                        ${r.total_amount} — {r.vendor}
                      </span>
                      <span className="text-[10px] font-bold bg-gray-200 text-gray-700 px-1.5 py-0.5 rounded">
                        {r.company}
                      </span>
                    </div>
                    <div className="text-[11px] text-gray-500 truncate mt-0.5">
                      {r.item_note ? `${r.item_note} • ` : ''}
                      {r.uploaded_by}
                      {r.created_at ? ` • ${new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}
                    </div>
                  </div>
                </div>

                <a
                  href={r.image_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-bold text-blue-600 hover:underline shrink-0"
                >
                  View Photo ↗
                </a>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}