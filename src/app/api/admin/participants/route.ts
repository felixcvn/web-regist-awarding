import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { getAllParticipants, writeAuditLog } from '@/lib/db';
import { rateLimit, getClientIp, rateLimitResponse } from '@/lib/ratelimit';
import { adminRegistrationSchema, csvSafe } from '@/lib/validation';
import { apiErrorResponse } from '@/lib/apiErrors';
import { validateCsrf, validateOrigin, forbiddenResponse } from '@/lib/csrf';
import { readJsonBody } from '@/lib/requestBody';
import { toPublicTicket } from '@/lib/publicTicket';
import { issueStudentTicket } from '@/lib/registration';
import { CATEGORY_OPTIONS, type CategoryType } from '@/lib/types';

export async function GET(request: Request) {
  const ip = getClientIp(request);
  const limit = await rateLimit(`participants:${ip}`, 60, 60_000);
  if (!limit.allowed) return rateLimitResponse(limit);

  try {
    const isAuthed = await verifyAdminAuth();
    if (!isAuthed) {
      return NextResponse.json({ error: 'Akses ditolak.' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const format = searchParams.get('format');
    const participants = await getAllParticipants();

    if (format === 'csv') {
      await writeAuditLog('export_csv', ip);
      const headers = ['ID Tiket', 'NIM/NIP', 'Nama Lengkap', 'Peran', 'Kategori', 'Angkatan', 'Program Studi', 'Email', 'No. WA', 'Status Kehadiran', 'Waktu Check-In', 'Waktu Daftar'];
      const rows = participants.map((p) => [
        `"${csvSafe(p.id)}"`,
        `"${csvSafe(p.nimNip)}"`,
        `"${csvSafe(p.name)}"`,
        `"${csvSafe(p.role)}"`,
        `"${csvSafe(p.category || '-')}"`,
        `"${csvSafe(p.batch || '-')}"`,
        `"${csvSafe(p.prodi || '-')}"`,
        `"${csvSafe(p.email)}"`,
        `"${csvSafe(p.phone || '-')}"`,
        `"${p.isCheckedIn ? 'Hadir' : 'Belum Hadir'}"`,
        `"${p.checkedInAt ? new Date(p.checkedInAt).toLocaleString('id-ID') : '-'}"`,
        `"${new Date(p.createdAt).toLocaleString('id-ID')}"`,
      ]);

      const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');

      return new NextResponse(csvContent, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Cache-Control': 'private, no-store',
          'Content-Disposition': `attachment; filename="FAN2026_Kehadiran_${new Date().toISOString().slice(0, 10)}.csv"`,
        },
      });
    }

    return NextResponse.json({ participants });
  } catch (error) {
    return apiErrorResponse(error, 'Gagal mengambil data peserta.');
  }
}

// Admin-only registration. The public route stays closed while the committee
// still needs to issue tickets manually.
export async function POST(request: Request) {
  const ip = getClientIp(request);
  const limit = await rateLimit(`admin-register:${ip}`, 30, 60_000);
  if (!limit.allowed) return rateLimitResponse(limit);

  try {
    const isAuthed = await verifyAdminAuth();
    if (!isAuthed) {
      return NextResponse.json({ error: 'Akses ditolak.' }, { status: 401 });
    }

    if (!validateOrigin(request) || !validateCsrf(request)) {
      return forbiddenResponse();
    }

    const parsed = adminRegistrationSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      const first = parsed.error.issues[0]?.message || 'Data tidak valid.';
      return NextResponse.json({ error: `Data tidak valid: ${first}` }, { status: 400 });
    }
    const { nimNip, name, category, email, phone } = parsed.data;

    if (!CATEGORY_OPTIONS.includes(category as CategoryType)) {
      return NextResponse.json({ error: 'Kategori civitas tidak valid!' }, { status: 400 });
    }

    const issued = await issueStudentTicket({
      nimNip,
      name,
      category: category as CategoryType,
      batch: '-',
      prodi: '-',
      email,
      phone,
    });
    if (!issued.ok) {
      return NextResponse.json({ error: issued.error }, { status: issued.status });
    }

    await writeAuditLog('admin_create_participant', ip, issued.participant.id);
    return NextResponse.json({
      success: true,
      emailSent: issued.emailSent,
      participant: toPublicTicket(issued.participant),
      ticketUrl: issued.ticketUrl,
    });
  } catch (error) {
    return apiErrorResponse(error, 'Gagal mendaftarkan peserta.');
  }
}
