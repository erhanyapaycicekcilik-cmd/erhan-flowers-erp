import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const STATUSES = ['NEW', 'ORDERED', 'DONE', 'REJECTED'];
const OPEN = ['NEW', 'ORDERED'];
const MAX_LINES = 50;
const MAX_LENGTH = 300;

export type RequestUser = { id: number; name: string; role?: string };

@Injectable()
export class SupplyRequestsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Açık istekler (acil olanlar üstte) + son 100 kapanan */
  async list() {
    const [open, closed] = await Promise.all([
      this.prisma.supplyRequest.findMany({ where: { status: { in: OPEN } }, orderBy: [{ urgent: 'desc' }, { createdAt: 'desc' }] }),
      this.prisma.supplyRequest.findMany({ where: { status: { notIn: OPEN } }, orderBy: { closedAt: 'desc' }, take: 100 }),
    ]);
    return { open, closed };
  }

  /** Henüz bakılmamış (NEW) istek sayısı — sistem sahibinin üst şeridi */
  async summary() {
    const [newCount, urgentCount] = await Promise.all([
      this.prisma.supplyRequest.count({ where: { status: 'NEW' } }),
      this.prisma.supplyRequest.count({ where: { status: 'NEW', urgent: true } }),
    ]);
    return { newCount, urgentCount };
  }

  /** Her satır ayrı bir istek olur */
  async create(body: { text?: unknown; urgent?: unknown }, user: RequestUser) {
    const lines = String(body?.text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) throw new BadRequestException('Eksik olan malzemeyi yazın.');
    if (lines.length > MAX_LINES) throw new BadRequestException(`Bir seferde en fazla ${MAX_LINES} satır yazılabilir.`);
    if (lines.some((l) => l.length > MAX_LENGTH)) throw new BadRequestException(`Bir satır en fazla ${MAX_LENGTH} karakter olabilir.`);
    const { count } = await this.prisma.supplyRequest.createMany({
      data: lines.map((text) => ({ text, urgent: body.urgent === true, createdById: user.id, createdByName: user.name })),
    });
    return { created: count };
  }

  /** Durum / cevap — sadece sistem sahibi */
  async update(id: number, body: { status?: unknown; ownerNote?: unknown }) {
    await this.find(id);
    const data: { status?: string; closedAt?: Date | null; ownerNote?: string | null } = {};
    if (body?.status !== undefined) {
      const status = String(body.status);
      if (!STATUSES.includes(status)) throw new BadRequestException('Geçersiz durum.');
      data.status = status;
      data.closedAt = OPEN.includes(status) ? null : new Date();
    }
    if (body?.ownerNote !== undefined) data.ownerNote = String(body.ownerNote ?? '').trim().slice(0, MAX_LENGTH) || null;
    return this.prisma.supplyRequest.update({ where: { id }, data });
  }

  /** Sistem sahibi hepsini, diğerleri sadece kendi yazdığı ve henüz bakılmamış isteği siler */
  async remove(id: number, user: RequestUser) {
    const row = await this.find(id);
    if (user.role !== 'OWNER' && (row.createdById !== user.id || row.status !== 'NEW')) {
      throw new ForbiddenException('Sadece kendi yazdığınız ve henüz işleme alınmamış isteği silebilirsiniz.');
    }
    await this.prisma.supplyRequest.delete({ where: { id } });
    return { ok: true };
  }

  private async find(id: number) {
    const row = Number.isInteger(id) ? await this.prisma.supplyRequest.findUnique({ where: { id } }) : null;
    if (!row) throw new NotFoundException('İstek bulunamadı.');
    return row;
  }
}
