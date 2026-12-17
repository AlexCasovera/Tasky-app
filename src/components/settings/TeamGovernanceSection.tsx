// src/components/settings/TeamGovernanceSection.tsx
// @ts-nocheck
import { useState } from 'react';
import { supabase } from '../../supabaseClient';
import { API_BASE_URL } from '../../utils';

export default function TeamGovernanceSection({
  teamMembers,
  setTeamMembers,
  masterCompanyList,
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
  handleDeleteMember
}) {
  const [originalMemberName, setOriginalMemberName] = useState('');
  const [isSavingMember, setIsSavingMember] = useState(false);

  const [memberInventoryAccess, setMemberInventoryAccess] = useState(false);
  const [memberSupplyAccess, setMemberSupplyAccess] = useState(false);
  const [memberSupplyCompanies, setMemberSupplyCompanies] = useState([]);
  const [memberAllowInProgress, setMemberAllowInProgress] = useState(false);
  const [memberCanCreateTasks, setMemberCanCreateTasks] = useState(false);
  const [memberTurnoverViewAccess, setMemberTurnoverViewAccess] = useState(false);
  const [memberMeetingNotesAccess, setMemberMeetingNotesAccess] = useState(false);
  const [memberReceiptScannerAccess, setMemberReceiptScannerAccess] = useState(false);

  const handleOpenEditMemberCustom = (member) => {
    handleOpenEditMember(member);
    setOriginalMemberName(member.name || '');
    setMemberPassword('');
    setMemberInventoryAccess(Boolean(member.inventoryAccess));
    setMemberSupplyAccess(Boolean(member.supplySheetAccess));
    setMemberAllowInProgress(Boolean(member.allowInProgress || member.allow_in_progress));
    setMemberCanCreateTasks(Boolean(member.canCreateTasks || member.can_create_tasks));
    setMemberTurnoverViewAccess(Boolean(member.turnoverViewAccess || member.turnover_view_access));
    setMemberMeetingNotesAccess(Boolean(member.meetingNotesAccess || member.meeting_notes_access));
    setMemberReceiptScannerAccess(Boolean(member.receiptScannerAccess || member.receipt_scanner_access));
    const rawComps = member.supplySheetCompanies || [];
    setMemberSupplyCompanies(Array.isArray(rawComps) ? rawComps : JSON.parse(rawComps || '[]'));
  };

  const handleResetMemberCustom = () => {
    resetMemberForm();
    setOriginalMemberName('');
    setMemberInventoryAccess(false);
    setMemberSupplyAccess(false);
    setMemberAllowInProgress(false);
    setMemberCanCreateTasks(false);
    setMemberTurnoverViewAccess(false);
    setMemberMeetingNotesAccess(false);
    setMemberReceiptScannerAccess(false);
    setMemberSupplyCompanies([]);
  };

  const toggleSupplyCompany = (companyName) => {
    setMemberSupplyCompanies(prev =>
      prev.includes(companyName)
        ? prev.filter(c => c !== companyName)
        : [...prev, companyName]
    );
  };

  const handleSaveMemberWithPermissions = async () => {
    if (!memberName.trim()) return alert('Please enter a full name.');
    if (!memberEmail.trim()) return alert('Please enter an email address.');

    if (!editingMemberId && !memberPassword.trim()) {
      return alert('Please enter a starting password (at least 6 characters) for the new employee.');
    }
    if (memberPassword.trim() && memberPassword.trim().length < 6) {
      return alert('Password must be at least 6 characters.');
    }

    setIsSavingMember(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const accessToken = session?.access_token;
      if (!accessToken) {
        return alert('Your admin session expired. Please refresh the page and log in again.');
      }

      const payload = {
        action: editingMemberId ? 'update' : 'create',
        userId: editingMemberId || undefined,
        oldName: originalMemberName,
        name: memberName.trim(),
        email: memberEmail.trim().toLowerCase(),
        password: memberPassword.trim(),
        slackUserId: memberSlackId.trim(),
        role: memberRole,
        color: memberColor,
        allowInProgress: memberAllowInProgress,
        canCreateTasks: memberCanCreateTasks,
        turnoverViewAccess: memberTurnoverViewAccess,
        meetingNotesAccess: memberMeetingNotesAccess,
        receiptScannerAccess: memberReceiptScannerAccess,
        inventoryAccess: memberInventoryAccess,
        supplySheetAccess: memberSupplyAccess,
        supplySheetCompanies: memberSupplyCompanies
      };

      const response = await fetch(`${API_BASE_URL}/api/router?route=manage-user`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify(payload)
      });

      const rawText = await response.text();
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`Server returned HTTP ${response.status}`);
      }

      if (!response.ok) {
        throw new Error(data.error || 'Failed to save user account.');
      }

      const { data: updatedProfiles } = await supabase.from('profiles').select('*');
      if (updatedProfiles) {
        setTeamMembers(updatedProfiles.map(p => ({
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
        })));
      }

      alert(
        editingMemberId
          ? `✓ Updated profile${memberPassword.trim() ? ' & reset password' : ''} for ${memberName.trim()}!`
          : `✓ Created login account for ${memberName.trim()}! They can sign in immediately.`
      );

      handleResetMemberCustom();
    } catch (err) {
      alert(`Account Error: ${err.message}`);
    } finally {
      setIsSavingMember(false);
    }
  };

  return (
    <>
      {/* ACTIVE TEAM MEMBERS LIST */}
      <div className="bg-white p-3 rounded-lg border border-gray-200">
        <div className="flex justify-between items-center mb-2">
          <h4 className="font-bold text-xs uppercase tracking-wider text-gray-500">Active Team Members</h4>
          <button
            type="button"
            onClick={handleResetMemberCustom}
            className="text-xs font-bold bg-[#A9B1A6] text-white px-2 py-0.5 rounded hover:bg-gray-600 transition"
          >
            + Add New
          </button>
        </div>

        <div className="flex flex-col gap-2">
          {teamMembers.map(member => (
            <div key={member.id} className="flex justify-between items-center p-2 rounded bg-gray-50 border border-gray-200">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: member.color }}></span>
                <div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-bold text-xs text-gray-800">{member.name} ({member.role.toUpperCase()})</span>
                    {member.canCreateTasks && (
                      <span className="text-[9px] font-bold bg-lime-100 text-lime-900 px-1 py-0.2 rounded uppercase">
                        ➕ Task Builder
                      </span>
                    )}
                    {member.turnoverViewAccess && (
                      <span className="text-[9px] font-bold bg-teal-100 text-teal-900 px-1 py-0.2 rounded uppercase">
                        🏨 Turnover View
                      </span>
                    )}
                    {member.allowInProgress && (
                      <span className="text-[9px] font-bold bg-amber-100 text-amber-900 px-1 py-0.2 rounded uppercase">
                        ▶️ In-Progress
                      </span>
                    )}
                    {member.inventoryAccess && (
                      <span className="text-[9px] font-bold bg-blue-100 text-blue-800 px-1 py-0.2 rounded uppercase">
                        📦 Inventory
                      </span>
                    )}
                    {member.supplySheetAccess && (
                      <span className="text-[9px] font-bold bg-emerald-100 text-emerald-800 px-1 py-0.2 rounded uppercase">
                        🧴 Supply Sheet
                      </span>
                    )}
                    {member.meetingNotesAccess && (
                      <span className="text-[9px] font-bold bg-purple-100 text-purple-900 px-1 py-0.2 rounded uppercase">
                        🎙️ Meeting Notes
                      </span>
                    )}
                    {member.receiptScannerAccess && (
                      <span className="text-[9px] font-bold bg-teal-100 text-teal-900 px-1 py-0.2 rounded uppercase">
                        🧾 Receipts
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-gray-500">
                    <span>{member.email}</span>
                    {member.slackUserId && (
                      <span className="bg-emerald-100 text-emerald-800 px-1 rounded font-mono font-bold">
                        Slack: {member.slackUserId}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleOpenEditMemberCustom(member)}
                className="text-xs font-bold text-blue-700 hover:underline shrink-0"
              >
                Edit
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* EDIT/CREATE PROFILE FORM */}
      <div className="bg-white p-4 rounded-lg border border-gray-200 flex flex-col gap-3">
        <h4 className="font-bold text-xs uppercase tracking-wider text-gray-700 border-b pb-1">
          {editingMemberId ? 'Edit Team Member Profile & Credentials' : 'Create New Team Member'}
        </h4>

        <div>
          <label className="block text-xs font-bold text-gray-700 mb-1">Full Name</label>
          <input
            type="text"
            value={memberName}
            onChange={(e) => setMemberName(e.target.value)}
            placeholder="e.g. Jordan Smith"
            className="w-full p-2 text-xs border border-gray-300 rounded focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-700 mb-1">Email Address</label>
          <input
            type="email"
            value={memberEmail}
            onChange={(e) => setMemberEmail(e.target.value)}
            placeholder="jordan@company.com"
            className="w-full p-2 text-xs border border-gray-300 rounded focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-700 mb-1">
            {editingMemberId ? 'Reset Password (Optional)' : 'Password *'}
          </label>
          <div className="relative flex items-center">
            <input
              type={showPassword ? 'text' : 'password'}
              value={memberPassword}
              onChange={(e) => setMemberPassword(e.target.value)}
              placeholder={editingMemberId ? 'Leave blank to keep current password' : 'Minimum 6 characters'}
              className="w-full p-2 text-xs border border-gray-300 rounded focus:outline-none pr-12"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-2 text-[10px] font-bold text-gray-500 hover:text-gray-800"
            >
              {showPassword ? 'HIDE' : 'SHOW'}
            </button>
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-700 mb-1">Slack User ID</label>
          <input
            type="text"
            value={memberSlackId}
            onChange={(e) => setMemberSlackId(e.target.value)}
            placeholder="e.g. U08S5KMHT08"
            className="w-full p-2 text-xs font-mono border border-gray-300 rounded focus:outline-none"
          />
          <span className="text-[10px] text-gray-500 mt-0.5 block">Find in Slack: Member profile - Three Dots (...) - Copy Member ID</span>
        </div>

        <div className="flex gap-3">
          <div className="w-1/2">
            <label className="block text-xs font-bold text-gray-700 mb-1">Role / Access</label>
            <select
              value={memberRole}
              onChange={(e) => setMemberRole(e.target.value)}
              className="w-full p-2 text-xs border border-gray-300 rounded bg-white"
            >
              <option value="admin">Admin (Master)</option>
              <option value="employee">Employee (Worker)</option>
            </select>
          </div>

          <div className="w-1/2">
            <label className="block text-xs font-bold text-gray-700 mb-1">Assigned Color</label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={memberColor}
                onChange={(e) => setMemberColor(e.target.value)}
                className="w-8 h-8 rounded border border-gray-300 cursor-pointer p-0 bg-white"
              />
              <span className="text-xs font-mono font-bold text-gray-600">{memberColor}</span>
            </div>
          </div>
        </div>

        {/* PERMISSION CONTROLS */}
        <div className="mt-2 pt-2 border-t border-gray-100 flex flex-col gap-2.5">
          <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={memberCanCreateTasks}
              onChange={(e) => setMemberCanCreateTasks(e.target.checked)}
              className="accent-lime-700 w-3.5 h-3.5 cursor-pointer"
            />
            <span className="font-bold">Grant Access to ➕ Employee Task Builder (One-Time & Checklist Tasks)</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={memberTurnoverViewAccess}
              onChange={(e) => setMemberTurnoverViewAccess(e.target.checked)}
              className="accent-teal-700 w-3.5 h-3.5 cursor-pointer"
            />
            <span className="font-bold">Grant Access to 🏨 Properties / Turnover View</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={memberAllowInProgress}
              onChange={(e) => setMemberAllowInProgress(e.target.checked)}
              className="accent-amber-600 w-3.5 h-3.5 cursor-pointer"
            />
            <span className="font-bold">Allow "In Progress" & EOD Carryover Status</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={memberMeetingNotesAccess}
              onChange={(e) => setMemberMeetingNotesAccess(e.target.checked)}
              className="accent-purple-600 w-3.5 h-3.5 cursor-pointer"
            />
            <span className="font-bold">Grant Access to Tools: 🎙️ AI Meeting Note Taker</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={memberReceiptScannerAccess}
              onChange={(e) => setMemberReceiptScannerAccess(e.target.checked)}
              className="accent-teal-600 w-3.5 h-3.5 cursor-pointer"
            />
            <span className="font-bold">Grant Access to Tools: 🧾 Receipt-to-Slack Scanner</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={memberInventoryAccess}
              onChange={(e) => setMemberInventoryAccess(e.target.checked)}
              className="accent-blue-600 w-3.5 h-3.5 cursor-pointer"
            />
            <span className="font-bold">Grant Access to Inventory Management Dashboard</span>
          </label>

          <div className="bg-gray-50 p-2.5 rounded border border-gray-200 flex flex-col gap-2">
            <label className="flex items-center gap-2 text-xs text-gray-800 cursor-pointer">
              <input
                type="checkbox"
                checked={memberSupplyAccess}
                onChange={(e) => setMemberSupplyAccess(e.target.checked)}
                className="accent-emerald-600 w-3.5 h-3.5 cursor-pointer"
              />
              <span className="font-bold">Grant Access to Daily Supply Sheet (Hoja de Químicos)</span>
            </label>
            <p className="text-[10px] text-gray-500 ml-5">
              Shows the "🧴 Supply Sheet" button on the main navigation bar for this employee.
            </p>

            {memberSupplyAccess && (
              <div className="ml-5 pt-1.5 border-t border-gray-200">
                <span className="text-[10px] font-bold text-gray-600 uppercase tracking-wider block mb-1">
                  Allowed Companies for Supply Sheet:
                </span>
                <div className="flex flex-col gap-1">
                  {masterCompanyList.map(comp => (
                    <label key={comp} className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={memberSupplyCompanies.includes(comp)}
                        onChange={() => toggleSupplyCompany(comp)}
                        className="accent-emerald-600 w-3 h-3"
                      />
                      <span>{comp}</span>
                    </label>
                  ))}
                </div>
                <span className="text-[9px] text-gray-400 block mt-1">
                  If 1 company is chosen, the form locks to it automatically without showing a dropdown.
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-between items-center pt-2 mt-1 border-t border-gray-200">
          {editingMemberId && (
            <button
              type="button"
              disabled={isSavingMember}
              onClick={() => handleDeleteMember(editingMemberId, memberName)}
              className="text-xs text-red-600 font-bold hover:underline disabled:opacity-50"
            >
              Delete Profile
            </button>
          )}
          <div className="flex gap-2 ml-auto">
            <button
              type="button"
              disabled={isSavingMember}
              onClick={handleResetMemberCustom}
              className="px-3 py-1.5 rounded text-xs font-bold text-gray-500 hover:bg-gray-100 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isSavingMember}
              onClick={handleSaveMemberWithPermissions}
              className="bg-[#333333] text-white px-4 py-1.5 rounded text-xs font-bold hover:bg-black transition disabled:opacity-50"
            >
              {isSavingMember
                ? editingMemberId
                  ? 'Updating...'
                  : 'Creating...'
                : editingMemberId
                ? 'Update Profile'
                : 'Add Member'}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}