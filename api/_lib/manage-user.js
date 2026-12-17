// api/_lib/manage-user.js
import { createClient } from '@supabase/supabase-js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    return res.status(500).json({
      error: 'SUPABASE_SERVICE_ROLE_KEY is not configured in Vercel Environment Variables.'
    });
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ error: 'Missing authorization token.' });
  }

  const { data: callerAuth, error: callerAuthErr } = await supabaseAdmin.auth.getUser(token);
  if (callerAuthErr || !callerAuth?.user?.id) {
    return res.status(401).json({ error: 'Invalid or expired session. Please refresh and try again.' });
  }

  const { data: callerProfile } = await supabaseAdmin
    .from('profiles')
    .select('role')
    .eq('id', callerAuth.user.id)
    .single();

  if (String(callerProfile?.role || '').toLowerCase() !== 'admin') {
    return res.status(403).json({ error: 'Only Admins can create or modify user accounts.' });
  }

  const {
    action,
    userId,
    oldName = '',
    name = '',
    email = '',
    password = '',
    slackUserId = '',
    role = 'employee',
    color = '#2A9D8F',
    allowInProgress = false,
    canCreateTasks = false,
    turnoverViewAccess = false,
    meetingNotesAccess = false,
    receiptScannerAccess = false,
    inventoryAccess = false,
    supplySheetAccess = false,
    supplySheetCompanies = []
  } = req.body || {};

  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPassword = String(password || '').trim();
  const cleanSlackId = String(slackUserId || '').trim();
  const initials = cleanName
    .split(/\s+/)
    .map(part => part[0])
    .join('')
    .toUpperCase()
    .slice(0, 2) || cleanEmail.slice(0, 2).toUpperCase();

  try {
    if (action === 'create') {
      if (!cleanName || !cleanEmail || !cleanPassword) {
        return res.status(400).json({ error: 'Full Name, Email Address, and Password are required.' });
      }
      if (cleanPassword.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters.' });
      }

      const { data: createdAuth, error: createAuthErr } = await supabaseAdmin.auth.admin.createUser({
        email: cleanEmail,
        password: cleanPassword,
        email_confirm: true,
        user_metadata: { name: cleanName }
      });

      if (createAuthErr) {
        return res.status(400).json({ error: createAuthErr.message });
      }

      const newUserId = createdAuth.user.id;

      const profilePayload = {
        id: newUserId,
        name: cleanName,
        initials,
        email: cleanEmail,
        role: role === 'admin' ? 'admin' : 'employee',
        color: color || '#2A9D8F',
        slack_user_id: cleanSlackId || null,
        allow_in_progress: Boolean(allowInProgress),
        can_create_tasks: Boolean(canCreateTasks),
        turnover_view_access: Boolean(turnoverViewAccess),
        meeting_notes_access: Boolean(meetingNotesAccess),
        receipt_scanner_access: Boolean(receiptScannerAccess),
        inventory_access: Boolean(inventoryAccess),
        supply_sheet_access: Boolean(supplySheetAccess),
        supply_sheet_companies: Array.isArray(supplySheetCompanies) ? supplySheetCompanies : []
      };

      const { error: profileErr } = await supabaseAdmin
        .from('profiles')
        .upsert(profilePayload);

      if (profileErr) {
        await supabaseAdmin.auth.admin.deleteUser(newUserId).catch(() => {});
        return res.status(400).json({ error: `Profile save failed: ${profileErr.message}` });
      }

      return res.status(200).json({
        success: true,
        user: {
          id: newUserId,
          name: cleanName,
          initials,
          email: cleanEmail,
          role: profilePayload.role,
          color: profilePayload.color,
          slackUserId: cleanSlackId,
          allowInProgress: profilePayload.allow_in_progress,
          canCreateTasks: profilePayload.can_create_tasks,
          turnoverViewAccess: profilePayload.turnover_view_access,
          meetingNotesAccess: profilePayload.meeting_notes_access,
          receiptScannerAccess: profilePayload.receipt_scanner_access,
          inventoryAccess: profilePayload.inventory_access,
          supplySheetAccess: profilePayload.supply_sheet_access,
          supplySheetCompanies: profilePayload.supply_sheet_companies
        }
      });
    }

    if (action === 'update') {
      if (!userId) {
        return res.status(400).json({ error: 'Missing userId for update.' });
      }
      if (!cleanName || !cleanEmail) {
        return res.status(400).json({ error: 'Full Name and Email Address are required.' });
      }
      if (cleanPassword && cleanPassword.length < 6) {
        return res.status(400).json({ error: 'New password must be at least 6 characters.' });
      }

      const authUpdates = {
        email: cleanEmail,
        email_confirm: true,
        user_metadata: { name: cleanName }
      };
      if (cleanPassword) {
        authUpdates.password = cleanPassword;
      }

      const { error: updateAuthErr } = await supabaseAdmin.auth.admin.updateUserById(
        userId,
        authUpdates
      );

      if (updateAuthErr) {
        return res.status(400).json({ error: `Auth update failed: ${updateAuthErr.message}` });
      }

      const profileUpdates = {
        name: cleanName,
        initials,
        email: cleanEmail,
        role: role === 'admin' ? 'admin' : 'employee',
        color: color || '#2A9D8F',
        slack_user_id: cleanSlackId || null,
        allow_in_progress: Boolean(allowInProgress),
        can_create_tasks: Boolean(canCreateTasks),
        turnover_view_access: Boolean(turnoverViewAccess),
        meeting_notes_access: Boolean(meetingNotesAccess),
        receipt_scanner_access: Boolean(receiptScannerAccess),
        inventory_access: Boolean(inventoryAccess),
        supply_sheet_access: Boolean(supplySheetAccess),
        supply_sheet_companies: Array.isArray(supplySheetCompanies) ? supplySheetCompanies : []
      };

      const { error: profileErr } = await supabaseAdmin
        .from('profiles')
        .update(profileUpdates)
        .eq('id', userId);

      if (profileErr) {
        return res.status(400).json({ error: `Profile update failed: ${profileErr.message}` });
      }

      const trimmedOldName = String(oldName || '').trim();
      if (trimmedOldName && trimmedOldName !== cleanName) {
        const { data: assignedTasks } = await supabaseAdmin
          .from('tasks')
          .select('id, assignees')
          .contains('assignees', [trimmedOldName]);

        if (Array.isArray(assignedTasks)) {
          for (const t of assignedTasks) {
            const nextAssignees = (t.assignees || []).map(a =>
              a === trimmedOldName ? cleanName : a
            );
            await supabase
              .from('tasks')
              .update({ assignees: nextAssignees })
              .eq('id', t.id);
          }
        }

        await supabaseAdmin
          .from('properties')
          .update({ turnover_manager: cleanName })
          .eq('turnover_manager', trimmedOldName);

        await supabaseAdmin
          .from('companies')
          .update({ inventory_manager: cleanName })
          .eq('inventory_manager', trimmedOldName);
      }

      return res.status(200).json({
        success: true,
        user: {
          id: userId,
          name: cleanName,
          initials,
          email: cleanEmail,
          role: profileUpdates.role,
          color: profileUpdates.color,
          slackUserId: cleanSlackId,
          allowInProgress: profileUpdates.allow_in_progress,
          canCreateTasks: profileUpdates.can_create_tasks,
          turnoverViewAccess: profileUpdates.turnover_view_access,
          meetingNotesAccess: profileUpdates.meeting_notes_access,
          receiptScannerAccess: profileUpdates.receipt_scanner_access,
          inventoryAccess: profileUpdates.inventory_access,
          supplySheetAccess: profileUpdates.supply_sheet_access,
          supplySheetCompanies: profileUpdates.supply_sheet_companies
        }
      });
    }

    return res.status(400).json({ error: 'Invalid action.' });
  } catch (err) {
    console.error('Manage User Error:', err);
    return res.status(500).json({ error: err.message });
  }
}