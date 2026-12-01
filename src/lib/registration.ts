import type { CategoryType, Participant } from './types';
import { createParticipant } from './db';
import { sendInvitationEmail } from './mailer';
import { rateLimit } from './ratelimit';

export interface IssueStudentTicketInput {
  nimNip: string;
  name: string;
  category: CategoryType;
  batch: string;
  prodi: string;
  email: string;
  phone: string;
}

export type IssueStudentTicketResult =
  | { ok: true; participant: Participant; emailSent: boolean; ticketUrl: string }
  | { ok: false; error: string; status: number };

// Shared by public and admin registration routes so validation order, email
// quota, and ticket URL stay identical.
export async function issueStudentTicket(input: IssueStudentTicketInput): Promise<IssueStudentTicketResult> {
  const normalizedEmail = input.email.trim().toLowerCase();

  const result = await createParticipant({
    nimNip: input.nimNip,
    name: input.name,
    role: 'Mahasiswa',
    category: input.category,
    batch: input.batch as Participant['batch'],
    prodi: input.prodi || '-',
    email: normalizedEmail,
    phone: input.phone || '-',
  });

  if (result.error) return { ok: false, error: result.error, status: result.status || 409 };
  const participant = result.participant;
  if (!participant) throw new Error('Participant creation returned no record.');

  // Only successful registrations consume the recipient's email-attempt quota.
  // Quota exhaustion or mail failure still returns the already-issued ticket.
  let emailSent = false;
  try {
    const emailLimit = await rateLimit(`register:email:${normalizedEmail}`, 2, 60 * 60_000);
    if (emailLimit.allowed) {
      const mail = await sendInvitationEmail({
        to: participant.email,
        name: participant.name,
        qrToken: participant.qrToken,
        category: participant.category,
        batch: participant.batch,
      });
      emailSent = mail.sent;
    }
  } catch (err) {
    console.error('Invitation email failed:', err);
  }

  return { ok: true, participant, emailSent, ticketUrl: `/ticket/${participant.qrToken}` };
}
