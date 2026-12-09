// src/components/SettingsModal.tsx
// @ts-nocheck
import { useState } from 'react';
import { enableNativePush } from '../utils';
import SlackReportsSection from './settings/SlackReportsSection';
import TeamGovernanceSection from './settings/TeamGovernanceSection';
import CompanyManagementSection from './settings/CompanyManagementSection';
import PropertiesQcModal from './settings/PropertiesQcModal';

const CLOUDFLARE_WORKER_URL = 'https://tasky-api.alejandro30425.workers.dev';

export default function SettingsModal({
  isSettingsOpen,
  setIsSettingsOpen,
  userRole,
  currentUserName,
  hiddenCompanies,
  setHiddenCompanies,
  masterCompanyList,
  hiddenMembers,
  setHiddenMembers,
  teamMembers,
  setTeamMembers,
  resetMemberForm,
  handleOpenEditMember,
  editingMemberId,
  memberName,
  setMemberName,
  memberEmail,
  setMemberEmail,
  memberPassword,
  setMemberPassword,
  memberSlackId,
  setMemberSlackId,
  showPassword,
  setShowPassword,
  memberRole,
  setMemberRole,
  memberColor,
  setMemberColor,
  handleDeleteMember,
  newCompanyInput,
  setNewCompanyInput,
  handleAddCompany,
  editingCompany,
  editingCompanyInput,
  setEditingCompanyInput,
  handleRenameCompany,
  setEditingCompany,
  handleDeleteCompany,
  formatDateKey,
  currentDate,
  companiesData,
  setCompaniesData,
  hideInventoryBtn,
  setHideInventoryBtn,
  hideSupplyBtn,
  setHideSupplyBtn,
  hideToolsBtn,
  setHideToolsBtn
}) {
  const [isQcManagerOpen, setIsQcManagerOpen] = useState(false);

  // Cloudflare R2 Offload State
  const [isCheckingR2, setIsCheckingR2] = useState(false);
  const [isOffloadingR2, setIsOffloadingR2] = useState(false);
  const [r2StatusText, setR2StatusText] = useState('');

  if (!isSettingsOpen) return null;

  const loggedInUserObj = teamMembers.find(m => m.name === currentUserName) || teamMembers[0];
  const targetMemberObj = teamMembers.find(m => m.name === (loggedInUserObj?.dispatch_target_name || currentUserName)) || teamMembers[0];

  const handleDryRunOneMonthOffload = async () => {
    setIsCheckingR2(true);
    setR2StatusText('Checking Supabase storage for photos older than 30 days...');
    try {
      const res = await fetch(`${CLOUDFLARE_WORKER_URL}/offload-photos?days=30&dryRun=true`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Dry run check failed');

      setR2StatusText(
        data.totalEligibleInSupabase === 0
          ? '✓ All caught up — 0 photos older than 30 days found in Supabase.'
          : `Found ${data.totalEligibleInSupabase} photo(s) older than 30 days (${data.totalEligibleMB} MB) ready to move to R2.`
      );
    } catch (err) {
      setR2StatusText(`⚠️ Check failed: ${err.message}`);
    } finally {
      setIsCheckingR2(false);
    }
  };

  const handleRunOneMonthOffload = async () => {
    if (
      !window.confirm(
        'Move all task photos older than 1 month (30 days) from Supabase to Cloudflare R2?\n\nAll photos remain viewable inside completed tasks, and Supabase storage space will be freed automatically.'
      )
    ) {
      return;
    }

    setIsOffloadingR2(true);
    let totalMoved = 0;
    let totalFailed = 0;
    let totalFreedMB = 0;
    let firstFailureReason = '';
    let keepGoing = true;
    let safetyLoops = 0;

    try {
      while (keepGoing && safetyLoops < 100) {
        safetyLoops++;
        setR2StatusText(
          totalMoved > 0
            ? `⏳ Moving batch ${safetyLoops}... (${totalMoved} moved so far, ${totalFreedMB.toFixed(2)} MB freed)`
            : '⏳ Scanning & moving first batch to Cloudflare R2...'
        );

        const res = await fetch(`${CLOUDFLARE_WORKER_URL}/offload-photos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ days: 30, limit: 8 })
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Offload request failed');

        totalMoved += data.movedCount || 0;
        totalFailed += data.failedCount || 0;
        totalFreedMB += Number(data.freedMB || 0);

        if (!firstFailureReason && Array.isArray(data.failed) && data.failed.length > 0) {
          firstFailureReason = `${data.failed[0].fileName}: ${data.failed[0].error}`;
        }

        if ((data.remainingEligibleInSupabase || 0) <= 0 || (data.movedCount || 0) === 0) {
          keepGoing = false;
        }
      }

      const summary =
        totalMoved === 0 && totalFailed === 0
          ? '✓ No photos older than 30 days needed to be moved.'
          : `✓ Offload complete! Moved ${totalMoved} photo(s) to Cloudflare R2 (${totalFreedMB.toFixed(2)} MB freed in Supabase)${
              totalFailed > 0 ? ` • ${totalFailed} failed (${firstFailureReason})` : ''
            }.`;

      setR2StatusText(summary);
      alert(summary);
    } catch (err) {
      const errMsg = `⚠️ Offload stopped after ${totalMoved} photo(s): ${err.message}`;
      setR2StatusText(errMsg);
      alert(errMsg);
    } finally {
      setIsOffloadingR2(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-end p-4 z-50" onMouseDown={() => setIsSettingsOpen(false)}>
      <div className="bg-[#F4F3ED] max-w-md w-full h-full rounded-l-lg shadow-2xl p-6 border-l border-gray-300 flex flex-col gap-4 animate-fade-in overflow-y-auto" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center border-b border-gray-300 pb-3">
          <div>
            <span className="text-xs font-bold text-[#A9B1A6] uppercase tracking-wider">
              {userRole === 'admin' ? 'System Governance' : 'My Preferences'}
            </span>
            <h2 className="text-2xl font-serif font-bold text-gray-900">
              {userRole === 'admin' ? 'Settings & Team' : 'App Settings'}
            </h2>
          </div>
          <button onClick={() => setIsSettingsOpen(false)} className="text-gray-400 hover:text-gray-700 font-bold">✕</button>
        </div>

        {/* PUSH NOTIFICATIONS */}
        <div className="bg-white p-4 rounded-lg border border-amber-300 flex justify-between items-center shadow-2xs">
          <div>
            <h4 className="font-bold text-xs uppercase tracking-wider text-amber-900">Device Push Alerts</h4>
            <p className="text-[11px] text-gray-500 mt-0.5">Enable native lock-screen notifications for this browser/device.</p>
          </div>
          <button
            onClick={() => enableNativePush(currentUserName || 'Alex M.')}
            className="bg-amber-100 text-amber-900 border border-amber-300 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-amber-200 transition shrink-0 shadow-2xs"
          >
            📲 Enable Push Alerts
          </button>
        </div>

        {/* ADMIN ONLY: PROPERTIES & AI QC STANDARDS LAUNCHER */}
        {userRole === 'admin' && (
          <div className="bg-white p-4 rounded-lg border border-blue-300 flex justify-between items-center shadow-2xs">
            <div>
              <h4 className="font-bold text-xs uppercase tracking-wider text-blue-950">🏨 Properties, Units & AI QC</h4>
              <p className="text-[11px] text-gray-500 mt-0.5">Configure rooms, blueprints, iCal links & AI photo reference rules.</p>
            </div>
            <button
              type="button"
              onClick={() => setIsQcManagerOpen(true)}
              className="bg-[#333333] hover:bg-black text-white px-3 py-2 rounded-lg text-xs font-bold transition shrink-0 shadow-2xs"
            >
              Manage →
            </button>
          </div>
        )}

        {/* SLACK MORNING DISPATCH & ADMIN EOD GROUP REPORT */}
        <SlackReportsSection
          userRole={userRole}
          loggedInUserObj={loggedInUserObj}
          targetMemberObj={targetMemberObj}
          teamMembers={teamMembers}
          setTeamMembers={setTeamMembers}
          formatDateKey={formatDateKey}
          currentDate={currentDate}
        />

        {/* ADMIN ONLY CONTROLS */}
        {userRole === 'admin' && (
          <>
            {/* DASHBOARD VISIBILITY */}
            <div className="bg-white p-4 rounded-lg border border-gray-200 flex flex-col gap-3 shadow-2xs">
              <h4 className="font-bold text-xs uppercase tracking-wider text-gray-700 border-b pb-1">Dashboard Visibility (This Device)</h4>
              <p className="text-[10px] text-gray-500">Uncheck items below to hide them from your personal dashboard UI without revoking your permissions.</p>

              <div className="flex gap-6 mt-1 flex-wrap">
                <div className="w-full sm:w-[45%] flex flex-col gap-2">
                  <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Features</span>
                  <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!hideInventoryBtn}
                      onChange={(e) => setHideInventoryBtn(!e.target.checked)}
                      className="accent-[#A9B1A6]"
                    />
                    Inventory Button
                  </label>
                  <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!hideSupplyBtn}
                      onChange={(e) => setHideSupplyBtn(!e.target.checked)}
                      className="accent-[#A9B1A6]"
                    />
                    Supply Sheet Button
                  </label>
                  <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!hideToolsBtn}
                      onChange={(e) => setHideToolsBtn(!e.target.checked)}
                      className="accent-[#A9B1A6]"
                    />
                    Tools Button
                  </label>
                </div>

                <div className="w-full sm:w-[45%] flex flex-col gap-2">
                  <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Companies</span>
                  {masterCompanyList.map(comp => (
                    <label key={comp} className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!hiddenCompanies.includes(comp)}
                        onChange={(e) => {
                          if (e.target.checked) setHiddenCompanies(prev => prev.filter(c => c !== comp));
                          else setHiddenCompanies(prev => [...prev, comp]);
                        }}
                        className="accent-[#A9B1A6]"
                      />
                      {comp}
                    </label>
                  ))}
                </div>

                <div className="w-full flex flex-col gap-2 mt-2">
                  <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Team Members</span>
                  <div className="grid grid-cols-2 gap-2">
                    {teamMembers.map(m => (
                      <label key={m.id} className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!hiddenMembers.includes(m.name)}
                          onChange={(e) => {
                            if (e.target.checked) setHiddenMembers(prev => prev.filter(n => n !== m.name));
                            else setHiddenMembers(prev => [...prev, m.name]);
                          }}
                          className="accent-[#A9B1A6]"
                        />
                        {m.name}
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* TEAM MEMBERS & PERMISSIONS */}
            <TeamGovernanceSection
              teamMembers={teamMembers}
              setTeamMembers={setTeamMembers}
              masterCompanyList={masterCompanyList}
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
            />

            {/* COMPANY MANAGEMENT & INVENTORY */}
            <CompanyManagementSection
              masterCompanyList={masterCompanyList}
              companiesData={companiesData}
              setCompaniesData={setCompaniesData}
              currentUserName={currentUserName}
              teamMembers={teamMembers}
              newCompanyInput={newCompanyInput}
              setNewCompanyInput={setNewCompanyInput}
              handleAddCompany={handleAddCompany}
              editingCompany={editingCompany}
              editingCompanyInput={editingCompanyInput}
              setEditingCompanyInput={setEditingCompanyInput}
              handleRenameCompany={handleRenameCompany}
              setEditingCompany={setEditingCompany}
              handleDeleteCompany={handleDeleteCompany}
            />

            {/* CLOUDFLARE R2 COLD STORAGE ARCHIVE */}
            <div className="bg-white p-4 rounded-lg border border-orange-300 flex flex-col gap-2.5 shadow-2xs">
              <div className="flex items-center justify-between gap-2 flex-wrap border-b border-gray-100 pb-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-base">☁️</span>
                  <h4 className="font-bold text-xs uppercase tracking-wider text-orange-950">
                    Cloudflare R2 Photo Archive
                  </h4>
                </div>
                <span className="text-[10px] font-bold bg-orange-100 text-orange-900 px-2 py-0.5 rounded">
                  Auto-Offload: &gt; 1 Year
                </span>
              </div>

              <p className="text-[11px] text-gray-600 leading-relaxed">
                Photos older than <strong>1 year (365 days)</strong> are automatically migrated to your 10 GB Cloudflare R2 bucket daily so Supabase storage stays free. Use the manual test button below to offload photos older than <strong>1 month (30 days)</strong> anytime.
              </p>

              {r2StatusText && (
                <div className="bg-orange-50/70 border border-orange-200 rounded px-2.5 py-2 text-[11px] font-semibold text-orange-950">
                  {r2StatusText}
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={isCheckingR2 || isOffloadingR2}
                  onClick={handleDryRunOneMonthOffload}
                  className="bg-gray-100 hover:bg-gray-200 text-gray-800 border border-gray-300 px-3 py-2 rounded text-xs font-bold transition disabled:opacity-50"
                >
                  {isCheckingR2 ? 'Checking...' : '🔍 Preview (> 1 Month)'}
                </button>

                <button
                  type="button"
                  disabled={isOffloadingR2 || isCheckingR2}
                  onClick={handleRunOneMonthOffload}
                  className="flex-1 bg-orange-600 hover:bg-orange-700 text-white px-4 py-2 rounded text-xs font-bold shadow-2xs transition disabled:opacity-50"
                >
                  {isOffloadingR2 ? '⏳ Offloading Photos to R2...' : '☁️ Offload All Photos (> 1 Month) to Cloudflare'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* DEDICATED MODAL: PROPERTIES, UNITS & AI QC STANDARDS */}
      <PropertiesQcModal
        isOpen={isQcManagerOpen}
        onClose={() => setIsQcManagerOpen(false)}
        currentUserName={currentUserName}
        teamMembers={teamMembers}
      />
    </div>
  );
}