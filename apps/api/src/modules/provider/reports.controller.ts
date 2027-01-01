import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { audit, reportCsv, reportOf, type Db } from '@kramik/server';
import { reportQuery, reportView, type ReportQuery, type ReportView } from '@kramik/shared';
import { AccessService } from '../../common/access.service';
import { Contract, CurrentUser, IdParam, TraceId, Zod, type Principal } from '../../common/http';
import { DB } from '../../common/tokens';
import { download, MoneyService } from '../payments/money.service';

@ApiTags('provider')
@Controller('provider/branches/:id')
export class ReportsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly money: MoneyService,
  ) {}
  private async open(userId: string, id: string, q: ReportQuery) {
    const { branch, permissions } = await this.access.requireBranch(userId, id, 'reports.view');
    const { from, to } = await this.money.span(q, branch.timezone, branch.dayEndsMin);
    return {
      branch,
      span: { branchId: id, timezone: branch.timezone, dayEndsMin: branch.dayEndsMin, from, to },
      seesMoney: permissions.has('payments.view'),
    };
  }
  @Get('reports')
  @Contract({ response: reportView })
  async report(
    @CurrentUser() p: Principal,
    @Param('id', IdParam) id: string,
    @Query(new Zod(reportQuery)) q: ReportQuery,
  ): Promise<ReportView> {
    const { branch, span, seesMoney } = await this.open(p.userId, id, q);
    const [report, services, staff, business] = await Promise.all([
      reportOf(this.db, span, q, seesMoney),
      this.db.service.findMany({
        where: { branchId: id },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, nameHi: true },
      }),
      this.db.staff.findMany({
        where: { branchId: id },
        orderBy: { displayName: 'asc' },
        select: { id: true, displayName: true },
      }),
      this.db.business.findUniqueOrThrow({ where: { id: branch.businessId } }),
    ]);
    return {
      branch: {
        id,
        name: branch.name,
        businessName: business.name,
        timezone: branch.timezone,
        isDemo: business.isDemo,
      },
      from: span.from,
      to: span.to,
      now: new Date().toISOString(),
      filters: { services, staff: staff.map((s) => ({ id: s.id, name: s.displayName })) },
      ...report,
    };
  }
  /** Taking data out of Kramik is written down: who, when and which days. */
  @Get('reports.csv')
  async file(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Query(new Zod(reportQuery)) q: ReportQuery,
  ) {
    const { branch, span, seesMoney } = await this.open(p.userId, id, q);
    const text = await reportCsv(this.db, span, q, seesMoney);
    await audit(this.db, {
      actorId: p.userId,
      action: 'report.exported',
      targetType: 'branch',
      targetId: id,
      businessId: branch.businessId,
      branchId: id,
      changes: { from: span.from, to: span.to },
      traceId,
    });
    return download(text, `kramik-report-${span.from}-${span.to}.csv`);
  }
}
