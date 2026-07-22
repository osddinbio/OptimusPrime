import { Global, Module } from '@nestjs/common';
import { PerformanceLoggerService } from './performance-logger.service';

@Global()
@Module({
  providers: [PerformanceLoggerService],
  exports: [PerformanceLoggerService],
})
export class LoggingModule {}
