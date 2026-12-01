import { NextResponse } from 'next/server';
import { CategoryType, BatchType, CATEGORY_OPTIONS, BATCH_OPTIONS } from '@/lib/types';
import { registrationSchema } from '@/lib/validation';
import { rateLimit, getClientIp, rateLimitResponse } from '@/lib/ratelimit';
import { verifyTurnstile } from '@/lib/turnstile';
import { readJsonBody } from '@/lib/requestBody';
import { apiErrorResponse } from '@/lib/apiErrors';
import { toPublicTicket } from '@/lib/publicTicket';
import { isRegistrationOpen, REGISTRATION_CLOSED_MESSAGE } from '@/lib/registrationStatus';
import { issueStudentTicket } from '@/lib/registration';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const limit = await rateLimit(`register:${ip}`, 5, 60_000);
  if (!limit.allowed) return rateLimitResponse(limit);

  if (!isRegistrationOpen()) {
    return NextResponse.json({ error: REGISTRATION_CLOSED_MESSAGE }, { status: 403 });
  }

  try {
    const body = await readJsonBody(request);
    const parsed = registrationSchema.safeParse(body);
    if (!parsed.success) {
      const first = parsed.error.issues[0]?.message || 'Data tidak valid.';
      return NextResponse.json({ error: `Data tidak valid: ${first}` }, { status: 400 });
    }
    const { nimNip, name, role, category, batch, prodi, email, phone } = parsed.data;

    // Honeypot: real users never see or fill this field.
    if (parsed.data.website?.trim()) {
      return NextResponse.json({ error: 'Data tidak valid.' }, { status: 400 });
    }

    // The public registration form only registers students. Do not let a direct
    // API caller bypass the student master check by submitting another role.
    if (role !== 'Mahasiswa') {
      return NextResponse.json({ error: 'Registrasi publik hanya tersedia untuk mahasiswa.' }, { status: 403 });
    }

    if (!CATEGORY_OPTIONS.includes(category as CategoryType)) {
      return NextResponse.json({ error: 'Kategori civitas tidak valid!' }, { status: 400 });
    }

    // Optional bot check (active only when TURNSTILE_SECRET_KEY is configured).
    if (process.env.TURNSTILE_SECRET_KEY) {
      const token = parsed.data.turnstileToken || '';
      if (!(await verifyTurnstile(token, ip))) {
        return NextResponse.json(
          { error: 'Verifikasi anti-bot gagal. Muat ulang halaman lalu coba lagi.' },
          { status: 400 }
        );
      }
    }

    const normalizedEmail = email.trim().toLowerCase();

    const resolvedBatch: BatchType =
      category === 'Perwakilan Angkatan' && BATCH_OPTIONS.includes(batch as BatchType) ? (batch as BatchType) : '-';

    const issued = await issueStudentTicket({
      nimNip,
      name,
      category: category as CategoryType,
      batch: resolvedBatch,
      prodi: prodi || '-',
      email: normalizedEmail,
      phone: phone || '-',
    });

    if (!issued.ok) {
      return NextResponse.json({ error: issued.error }, { status: issued.status });
    }

    return NextResponse.json({
      success: true,
      emailSent: issued.emailSent,
      participant: toPublicTicket(issued.participant),
      ticketUrl: issued.ticketUrl,
    });
  } catch (err) {
    return apiErrorResponse(err, 'Terjadi kesalahan sistem saat memproses registrasi.');
  }
}
