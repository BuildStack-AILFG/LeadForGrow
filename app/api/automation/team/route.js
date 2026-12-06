import { NextResponse } from 'next/server';
import { dbConnect } from '@/lib/mongodb';
import TeamMember from '@/models/automation/TeamMember';
import User from '@/models/User';
import UserAccess from '@/models/access/UserAccess';
import bcrypt from 'bcryptjs';
import { withTenantAuth, resolveTenant } from '@/lib/auth';
import { serverErrorMessage } from '@/lib/api/serverError';
import { generateTempPassword, buildInviteEmail, sendWorkspaceEmail, loginUrlFor } from '@/lib/team/inviteEmail';

const ROLE_LABELS = { owner: 'Owner', admin: 'Admin', manager: 'Manager', team_member: 'Team member', sales_agent: 'Sales agent', support: 'Support' };

function requestOrigin(req) {
  const host = (req.headers.get('x-forwarded-host') || req.headers.get('host') || '').split(',')[0].trim();
  const proto = (req.headers.get('x-forwarded-proto') || (host.startsWith('localhost') ? 'http' : 'https')).split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

export const GET = withTenantAuth(async (request) => {
  try {
    const tenant = await resolveTenant(request);
    if (tenant.error) {
      return NextResponse.json({ success: false, error: tenant.error }, { status: tenant.status });
    }

    const { business } = tenant;

    const members = await TeamMember.find({ businessId: business._id })
      .populate('userId', 'email firstName lastName phone lastActivityAt')
      .lean();

    // The legacy `role` field only distinguishes owner/admin/team_member — the real
    // assignment (including custom roles) lives in UserAccess.roleSlug. Attach it here
    // so the Team & Access role dropdown can reflect a member's actual custom role
    // instead of collapsing everything non-owner/admin to "Sales Agent".
    const accessRecords = await UserAccess.find({
      businessId: business._id,
      userId: { $in: members.map((m) => m.userId?._id).filter(Boolean) },
    }).lean();
    const roleSlugByUserId = new Map(accessRecords.map((a) => [String(a.userId), a.roleSlug]));
    const enriched = members.map((m) => ({
      ...m,
      roleSlug: roleSlugByUserId.get(String(m.userId?._id)) || m.role,
    }));

    return NextResponse.json({ success: true, data: enriched });
  } catch (error) {
    console.error('Error fetching team:', error);
    return NextResponse.json({ success: false, error: 'Failed' }, { status: 500 });
  }
});

export const POST = withTenantAuth(async (request) => {
  try {
    const tenant = await resolveTenant(request);
    if (tenant.error) {
      return NextResponse.json({ success: false, error: tenant.error }, { status: tenant.status });
    }

    const { business } = tenant;
    const body = await request.json();
    const { email, firstName, lastName, phone, role, password } = body;

    if (!email) {
      return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });
    }

    // Check quota
    const currentMemberCount = await TeamMember.countDocuments({ businessId: business._id });
    const maxMembers = business.quotas?.maxTeamMembers ?? 1;

    if (currentMemberCount >= maxMembers) {
      return NextResponse.json({
        success: false,
        error: `Team member limit reached (${maxMembers}). Please upgrade your plan.`,
        requiresUpgrade: true
      }, { status: 403 });
    }

    // Check if user already exists
    let targetUser = await User.findOne({ email: email.toLowerCase() });

    if (targetUser) {
      // Check if already in this business
      const existingMember = await TeamMember.findOne({
        userId: targetUser._id,
        businessId: business._id
      });
      if (existingMember) {
        return NextResponse.json({ success: false, error: 'User is already a team member' }, { status: 400 });
      }
    } else {
      // Create a new user for the team member. The password is temporary either way: the member must choose
      // their own at first login, so the emailed one stops working once used.
      const tempPassword = (typeof password === 'string' && password.trim()) ? password.trim() : generateTempPassword(email);
      const hashedPassword = await bcrypt.hash(tempPassword, 10);

      targetUser = await User.create({
        email: email.toLowerCase(),
        password: hashedPassword,
        businessId: business._id,
        firstName,
        lastName,
        phone,
        role: 'TEAM_MEMBER', // matches User model enum
        mustRotatePassword: true,
      });
      targetUser._tempPassword = tempPassword; // Attach for return
    }

    // Create TeamMember record
    const teamMember = await TeamMember.create({
      businessId: business._id,
      userId: targetUser._id,
      role: role || 'team_member',
      active: true
    });

    const populatedMember = await TeamMember.findById(teamMember._id)
      .populate('userId', 'email firstName lastName phone lastActivityAt')
      .lean();

    // Include login credentials in response when a new user account was created (an existing
    // account keeps its own password, so none is shown or emailed).
    if (targetUser._tempPassword) {
      populatedMember.temporaryPassword = targetUser._tempPassword;
    }

    // Email the new member their login details (from the workspace's mailbox, else the platform sender).
    const inviter = request.user?.userId ? await User.findById(request.user.userId).select('firstName lastName email').lean() : null;
    const inviterName = inviter ? ([inviter.firstName, inviter.lastName].filter(Boolean).join(' ') || inviter.email) : '';
    const mail = buildInviteEmail({
      businessName: business.businessName,
      inviterName,
      firstName: firstName || targetUser.firstName,
      email: targetUser.email,
      password: targetUser._tempPassword || null,
      loginUrl: loginUrlFor(requestOrigin(request)),
      roleLabel: ROLE_LABELS[role] || '',
    });
    const sent = await sendWorkspaceEmail(business, { to: targetUser.email, ...mail });
    if (!sent.success) console.warn(`[Team] invite email to new member failed: ${sent.error}`);
    populatedMember.inviteEmail = sent.success ? { sent: true, via: sent.via } : { sent: false, error: sent.error };

    return NextResponse.json({ success: true, data: populatedMember }, { status: 201 });
  } catch (error) {
    console.error('Error adding team member:', error);
    return NextResponse.json({ success: false, error: serverErrorMessage(error) || 'Failed to add member' }, { status: 500 });
  }
});

export const DELETE = withTenantAuth(async (request) => {
  try {
    const tenant = await resolveTenant(request);
    if (tenant.error) {
      return NextResponse.json({ success: false, error: tenant.error }, { status: tenant.status });
    }

    const { searchParams } = new URL(request.url);
    const memberId = searchParams.get('memberId');

    if (!memberId) {
      return NextResponse.json({ success: false, error: 'Member ID required' }, { status: 400 });
    }

    // Ensure member belongs to this business
    const member = await TeamMember.findOne({ _id: memberId, businessId: tenant.business._id });
    if (!member) {
      return NextResponse.json({ success: false, error: 'Member not found or unauthorized' }, { status: 404 });
    }

    if (member.role === 'owner') {
      return NextResponse.json({ success: false, error: 'Cannot remove the account owner' }, { status: 400 });
    }

    await TeamMember.findByIdAndDelete(memberId);

    return NextResponse.json({ success: true, message: 'Member removed successfully' });
  } catch (error) {
    console.error('Error removing team member:', error);
    return NextResponse.json({ success: false, error: 'Failed' }, { status: 500 });
  }
});
