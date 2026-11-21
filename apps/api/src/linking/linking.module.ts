import { Module } from '@nestjs/common';
import { AssignmentService } from '../family/assignment.service';
import { LinkingService } from './linking.service';

@Module({ providers: [AssignmentService, LinkingService], exports: [AssignmentService, LinkingService] })
export class LinkingModule {}
