// src/components/settings/CompanyManagementSection.tsx
// @ts-nocheck
import { useState } from 'react';
import { supabase } from '../../supabaseClient';

export default function CompanyManagementSection({
  masterCompanyList,
  companiesData,
  setCompaniesData,
  currentUserName,
  teamMembers,
  newCompanyInput,
  setNewCompanyInput,
  handleAddCompany,
  editingCompany,
  editingCompanyInput,
  setEditingCompanyInput,
  handleRenameCompany,
  setEditingCompany,
  handleDeleteCompany
}) {
  const [savingChannelComp, setSavingChannelComp] = useState(null);
  const [savedChannelMsg, setSavedChannelMsg] = useState({});

  const toggleCompanyInventory = async (companyName, currentStatus) => {
    const newStatus = !currentStatus;

    if (typeof setCompaniesData === 'function') {
      setCompaniesData(prev => {
        const exists = prev.some(c => c.name === companyName);
        if (exists) {
          return prev.map(c => (c.name === companyName ? { ...c, inventory_enabled: newStatus } : c));
        }
        return [...prev, { name: companyName, inventory_enabled: newStatus, inventory_manager: currentUserName }];
      });
    }

    try {
      const { data, error } = await supabase
        .from('companies')
        .update({ inventory_enabled: newStatus })
        .eq('name', companyName)
        .select();

      if (error) {
        alert(`Error updating company inventory: ${error.message}`);
        if (typeof setCompaniesData === 'function') {
          setCompaniesData(prev =>
            prev.map(c => (c.name === companyName ? { ...c, inventory_enabled: currentStatus } : c))
          );
        }
      } else if (!data || data.length === 0) {
        await supabase
          .from('companies')
          .upsert({ name: companyName, inventory_enabled: newStatus, inventory_manager: currentUserName });
      }
    } catch (err) {
      console.error('Failed to toggle company inventory:', err);
    }
  };

  const toggleCompanyReceipts = async (companyName, currentStatus) => {
    const newStatus = !currentStatus;

    if (typeof setCompaniesData === 'function') {
      setCompaniesData(prev =>
        prev.map(c => (c.name === companyName ? { ...c, receipts_enabled: newStatus } : c))
      );
    }

    const { error } = await supabase
      .from('companies')
      .update({ receipts_enabled: newStatus })
      .eq('name', companyName);

    if (error) {
      alert(`Error updating company receipt scanner toggle: ${error.message}`);
      if (typeof setCompaniesData === 'function') {
        setCompaniesData(prev =>
          prev.map(c => (c.name === companyName ? { ...c, receipts_enabled: currentStatus } : c))
        );
      }
    }
  };

  const handleCompanyManagerChange = async (companyName, managerName) => {
    if (typeof setCompaniesData === 'function') {
      setCompaniesData(prev =>
        prev.map(c => (c.name === companyName ? { ...c, inventory_manager: managerName } : c))
      );
    }

    const { error } = await supabase
      .from('companies')
      .update({ inventory_manager: managerName || null })
      .eq('name', companyName);

    if (error) alert(`Error saving inventory manager: ${error.message}`);
  };

  const handleSaveReceiptsChannel = async (companyName, channelId) => {
    setSavingChannelComp(companyName);
    const cleanId = (channelId || '').trim();
    const { error } = await supabase
      .from('companies')
      .update({ receipts_slack_channel_id: cleanId || null })
      .eq('name', companyName);

    if (error) {
      alert(`Error saving Receipts Slack Channel ID: ${error.message}`);
    } else {
      setSavedChannelMsg(prev => ({ ...prev, [companyName]: '✓ Saved' }));
      setTimeout(() => {
        setSavedChannelMsg(prev => ({ ...prev, [companyName]: '' }));
      }, 2500);
    }
    setSavingChannelComp(null);
  };

  return (
    <div className="bg-white p-4 rounded-lg border border-gray-200 flex flex-col gap-3 mt-2">
      <h4 className="font-bold text-xs uppercase tracking-wider text-gray-700 border-b pb-1">Company Management, Receipts & Inventory</h4>
      <div className="flex gap-2">
        <input
          type="text"
          value={newCompanyInput}
          onChange={(e) => setNewCompanyInput(e.target.value)}
          placeholder="New Company Name"
          className="flex-1 p-2 text-xs border border-gray-300 rounded focus:outline-none"
        />
        <button
          onClick={handleAddCompany}
          className="bg-[#333333] text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-black transition"
        >
          Add
        </button>
      </div>

      <div className="flex flex-col gap-2 mt-2">
        {masterCompanyList.map(comp => {
          const companyObj = (companiesData || []).find(c => c.name === comp);
          const isInventoryEnabled = Boolean(companyObj?.inventory_enabled);
          const isReceiptsEnabled = companyObj?.receipts_enabled !== false;
          const currentManager = companyObj?.inventory_manager || currentUserName || '';
          const receiptsChannelId = companyObj?.receipts_slack_channel_id || '';

          return (
            <div key={comp} className="flex flex-col bg-gray-50 p-2.5 rounded border border-gray-200 text-xs gap-2">
              <div className="flex justify-between items-center">
                {editingCompany === comp ? (
                  <div className="flex items-center gap-2 w-full">
                    <input
                      type="text"
                      value={editingCompanyInput}
                      onChange={(e) => setEditingCompanyInput(e.target.value)}
                      className="flex-1 p-1 text-xs border border-gray-300 rounded focus:outline-none bg-white font-bold"
                    />
                    <button
                      onClick={() => handleRenameCompany(comp, editingCompanyInput)}
                      className="text-green-700 font-bold hover:underline"
                    >
                      Save
                    </button>
                    <button
                      onClick={() => setEditingCompany(null)}
                      className="text-gray-500 font-bold hover:underline"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    <span className="font-bold text-gray-800 text-sm">{comp}</span>
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => {
                          setEditingCompany(comp);
                          setEditingCompanyInput(comp);
                        }}
                        className="text-blue-600 font-bold hover:underline"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => handleDeleteCompany(comp)}
                        className="text-red-500 font-bold hover:underline"
                      >
                        Remove
                      </button>
                    </div>
                  </>
                )}
              </div>

              {!editingCompany && (
                <div className="flex flex-col gap-2 pt-2 border-t border-gray-200/60">
                  {/* RECEIPT SCANNER TOGGLE */}
                  <div className="flex justify-between items-center">
                    <span className="text-[11px] text-gray-600 font-semibold">Receipt Scanner:</span>
                    <button
                      type="button"
                      onClick={() => toggleCompanyReceipts(comp, isReceiptsEnabled)}
                      className={`px-2.5 py-1 rounded text-[10px] font-bold uppercase tracking-wider transition border ${
                        isReceiptsEnabled
                          ? 'bg-teal-100 text-teal-900 border-teal-300 shadow-2xs hover:bg-teal-200'
                          : 'bg-gray-200 text-gray-500 border-gray-300 hover:bg-gray-300'
                      }`}
                    >
                      {isReceiptsEnabled ? '✓ Enabled' : '○ Hidden'}
                    </button>
                  </div>

                  {/* RECEIPTS SLACK CHANNEL ID */}
                  {isReceiptsEnabled && (
                    <div className="flex flex-col gap-1 bg-white p-2 rounded border border-gray-200">
                      <div className="flex justify-between items-center">
                        <span className="text-[10px] font-bold text-gray-700 uppercase tracking-wider">
                          🧾 Receipts Slack Channel ID:
                        </span>
                        {savedChannelMsg[comp] ? (
                          <span className="text-[10px] font-bold text-emerald-700">{savedChannelMsg[comp]}</span>
                        ) : receiptsChannelId.trim() ? (
                          <span className="text-[9px] font-bold bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded">✓ Linked</span>
                        ) : (
                          <span className="text-[9px] font-bold bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">Not Set</span>
                        )}
                      </div>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={receiptsChannelId}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (typeof setCompaniesData === 'function') {
                              setCompaniesData(prev =>
                                prev.map(c => (c.name === comp ? { ...c, receipts_slack_channel_id: val } : c))
                              );
                            }
                          }}
                          placeholder="e.g. C08XXXXXXXX"
                          className="flex-1 p-1.5 text-xs font-mono border border-gray-300 rounded bg-gray-50 focus:bg-white focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={savingChannelComp === comp}
                          onClick={() => handleSaveReceiptsChannel(comp, receiptsChannelId)}
                          className="bg-gray-800 hover:bg-black text-white px-2.5 py-1 rounded text-[11px] font-bold transition"
                        >
                          {savingChannelComp === comp ? '...' : 'Save'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* INVENTORY MODULE TOGGLE */}
                  <div className="flex justify-between items-center">
                    <span className="text-[11px] text-gray-600 font-semibold">Inventory Module:</span>
                    <button
                      type="button"
                      onClick={() => toggleCompanyInventory(comp, isInventoryEnabled)}
                      className={`px-2.5 py-1 rounded text-[10px] font-bold uppercase tracking-wider transition border ${
                        isInventoryEnabled
                          ? 'bg-emerald-100 text-emerald-800 border-emerald-300 shadow-2xs hover:bg-emerald-200'
                          : 'bg-gray-200 text-gray-500 border-gray-300 hover:bg-gray-300'
                      }`}
                    >
                      {isInventoryEnabled ? '✓ Enabled' : '○ Disabled'}
                    </button>
                  </div>

                  {isInventoryEnabled && (
                    <div className="flex flex-col gap-1 bg-white p-2 rounded border border-gray-200">
                      <span className="text-[10px] font-bold text-gray-700 uppercase tracking-wider">
                        🔔 Inventory & Supply Manager (Notification Receiver):
                      </span>
                      <select
                        value={currentManager}
                        onChange={(e) => handleCompanyManagerChange(comp, e.target.value)}
                        className="text-xs font-bold p-1.5 border border-gray-300 rounded bg-gray-50 focus:outline-none"
                      >
                        <option value="">Select Manager...</option>
                        {teamMembers.map(m => (
                          <option key={m.id} value={m.name}>
                            {m.name} {m.slackUserId ? '✓' : '(No Slack ID)'}
                          </option>
                        ))}
                      </select>
                      <span className="text-[9px] text-gray-400">
                        This person receives all low-stock Slack pings, supply request notifications, and the dashboard action banner for {comp}.
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}