import { Controller, Get, Inject } from '@nestjs/common';
import { EvaluationService } from './evaluation.service';

@Controller('evaluation')
export class EvaluationController {
  constructor(@Inject(EvaluationService) private readonly evaluation: EvaluationService) {}

  @Get('report')
  report() { return this.evaluation.getReport(); }
}
