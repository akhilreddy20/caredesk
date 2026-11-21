import { BadRequestException, Controller, Get, Inject, Query } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { askQuerySchema } from './search.schema';
import { SearchService } from './search.service';

@Controller('search')
export class SearchController {
  constructor(@Inject(SearchService) private readonly search: SearchService) {}
  @Get('ask')
  ask(@CurrentUser() user: AuthenticatedUser, @Query() query: unknown) {
    const parsed = askQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException('Provide only q, search text containing 1 to 2000 characters.');
    return this.search.ask(user.id, parsed.data.q);
  }
}
