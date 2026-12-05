import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

export interface AdmitCardInput {
  name: string;
  applicantId: string;
  centreCode: string;
  districtId: string;
  shift: 1 | 2 | 3;
  seatNo: number;
  photo: Buffer;
  qrPayload: string;
  issuedAt: Date;
}

const SHIFT_TIMES: Record<1 | 2 | 3, string> = { 1: '09:00-11:00', 2: '13:00-15:00', 3: '17:00-19:00' };
const PHOTO_BOX: [number, number] = [96, 120];
const QR_SIZE = 140;
const MARGIN = 40;

/**
 * Renders one admit card. Deterministic: the same input gives the same bytes, because the only
 * time-dependent fields (creation and modification dates) come from `issuedAt`.
 */
export async function renderAdmitCard(input: AdmitCardInput): Promise<Buffer> {
  const qr = await QRCode.toBuffer(input.qrPayload, { type: 'png', errorCorrectionLevel: 'M', margin: 1, width: QR_SIZE });
  const doc = new PDFDocument({
    size: 'A5',
    margin: MARGIN,
    info: { Title: `Admit card ${input.applicantId}`, Producer: 'ParikshaHub', Creator: 'ParikshaHub', CreationDate: input.issuedAt, ModDate: input.issuedAt },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  doc.font('Helvetica-Bold').fontSize(16).text('ParikshaHub Recruitment Exam 2026', { align: 'center' });
  doc.font('Helvetica').fontSize(11).text('Admit Card', { align: 'center' }).moveDown(1.5);

  const top = doc.y;
  doc.image(input.photo, doc.page.width - MARGIN - PHOTO_BOX[0], top, { fit: PHOTO_BOX });
  const rows: Array<[string, string]> = [
    ['Name', input.name],
    ['Applicant ID', input.applicantId],
    ['Centre', input.centreCode],
    ['District', input.districtId],
    ['Shift', `${input.shift} (${SHIFT_TIMES[input.shift]})`],
    ['Seat', String(input.seatNo)],
  ];
  doc.y = top;
  for (const [label, value] of rows) {
    doc.font('Helvetica-Bold').fontSize(10).text(`${label}: `, MARGIN, doc.y, { continued: true }).font('Helvetica').text(value);
    doc.moveDown(0.4);
  }

  doc.image(qr, MARGIN, Math.max(doc.y, top + PHOTO_BOX[1]) + 20, { width: QR_SIZE });
  doc
    .fontSize(8)
    .text('Scan to verify this card. Carry photo ID. Report 30 minutes before your shift.', MARGIN, doc.page.height - MARGIN - 30, { align: 'center' });
  doc.end();
  return done;
}
