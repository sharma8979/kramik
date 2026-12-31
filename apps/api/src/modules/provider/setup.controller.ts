import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { notFound, type Db } from '@kramik/server';
import {
  applyScheduleInput,
  branchPolicyInput,
  branchSetupView,
  createResourceInput,
  createServiceInput,
  createStaffInput,
  exceptionInput,
  updateBranchInput,
  updateResourceInput,
  updateServiceInput,
  updateStaffInput,
  type serviceTerms,
} from '@kramik/shared';
import type { z } from 'zod';
import { DB } from '../../common/tokens';
import { Contract, CurrentUser, IdParam, TraceId, Zod, type Principal } from '../../common/http';
import { pricingColumns } from './service-view';
import { SetupService } from './setup.service';

const versionOf = ({ pricing, ...rest }: z.output<typeof serviceTerms>) => ({
  ...rest,
  ...pricingColumns(pricing),
});

/** Every write answers with the refreshed setup view, so the screen always shows what was stored. */
@ApiTags('provider')
@Controller('provider')
export class SetupController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly setup: SetupService,
  ) {}

  @Get('branches/:id/setup')
  @Contract({ response: branchSetupView })
  view(@CurrentUser() p: Principal, @Param('id', IdParam) id: string) {
    return this.setup.view(p.userId, id);
  }

  @Patch('branches/:id')
  @Contract({ body: updateBranchInput, response: branchSetupView })
  branch(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(updateBranchInput)) body: z.output<typeof updateBranchInput>,
  ) {
    return this.setup.updateBranch({ userId, traceId }, id, body);
  }

  @Post('branches/:id/policy')
  @Contract({ body: branchPolicyInput, response: branchSetupView, status: 201 })
  policy(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(branchPolicyInput)) body: z.output<typeof branchPolicyInput>,
  ) {
    return this.setup.setPolicy({ userId, traceId }, id, body);
  }

  @Post('services')
  @Contract({ body: createServiceInput, response: branchSetupView, status: 201 })
  addService(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(createServiceInput)) { branchId, terms, ...data }: z.output<typeof createServiceInput>,
  ) {
    return this.setup.createService({ userId, traceId }, branchId, data, versionOf(terms));
  }

  @Patch('services/:id')
  @Contract({ body: updateServiceInput, response: branchSetupView })
  updateService(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(updateServiceInput)) { terms, ...data }: z.output<typeof updateServiceInput>,
  ) {
    return this.setup.updateService({ userId, traceId }, id, data, terms && versionOf(terms));
  }

  @Post('staff')
  @Contract({ body: createStaffInput, response: branchSetupView, status: 201 })
  addStaff(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(createStaffInput)) { branchId, ...data }: z.output<typeof createStaffInput>,
  ) {
    return this.setup.createStaff({ userId, traceId }, branchId, data);
  }

  @Patch('staff/:id')
  @Contract({ body: updateStaffInput, response: branchSetupView })
  async updateStaff(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(updateStaffInput)) { displayName, ...data }: z.output<typeof updateStaffInput>,
  ) {
    const resource = await this.db.resource.findUnique({ where: { staffId: id } });
    if (!resource) throw notFound('Team member');
    return this.setup.updateResource({ userId, traceId }, resource.id, { ...data, name: displayName });
  }

  @Post('resources')
  @Contract({ body: createResourceInput, response: branchSetupView, status: 201 })
  addResource(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(createResourceInput)) { branchId, ...data }: z.output<typeof createResourceInput>,
  ) {
    return this.setup.createResource({ userId, traceId }, branchId, data);
  }

  @Patch('resources/:id')
  @Contract({ body: updateResourceInput, response: branchSetupView })
  updateResource(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(updateResourceInput)) body: z.output<typeof updateResourceInput>,
  ) {
    return this.setup.updateResource({ userId, traceId }, id, body);
  }

  @Post('shifts')
  @HttpCode(200)
  @Contract({ body: applyScheduleInput, response: branchSetupView })
  schedule(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(applyScheduleInput)) body: z.output<typeof applyScheduleInput>,
  ) {
    return this.setup.applySchedule({ userId, traceId }, body);
  }

  @Post('availability-exceptions')
  @Contract({ body: exceptionInput, response: branchSetupView, status: 201 })
  addException(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(exceptionInput)) body: z.output<typeof exceptionInput>,
  ) {
    return this.setup.addException({ userId, traceId }, body);
  }

  @Delete('availability-exceptions/:id')
  @Contract({ response: branchSetupView })
  removeException(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
  ) {
    return this.setup.removeException({ userId, traceId }, id);
  }
}
