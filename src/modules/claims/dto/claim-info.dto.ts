import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { Trim } from '../../../common/decorators/trim.decorator.js';
import type { ClaimInfoTarget } from '../../../generated/prisma/enums.js';
import {
  CLAIM_INFO_ANSWER_MAX_LENGTH,
  CLAIM_INFO_QUESTION_MAX_LENGTH,
  CLAIM_INFO_TARGETS,
} from '../claim-info.rules.js';

/** POST /admin/claims/:claimId/info-requests (RF-38). */
export class AskClaimInfoDto {
  @IsIn(CLAIM_INFO_TARGETS, {
    message: `target debe ser uno de: ${CLAIM_INFO_TARGETS.join(', ')}`,
  })
  target: ClaimInfoTarget;

  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'question es obligatoria' })
  @MaxLength(CLAIM_INFO_QUESTION_MAX_LENGTH)
  question: string;
}

/** POST /orders/:orderId/claim/info-requests/:requestId/answer (RF-38). */
export class AnswerClaimInfoDto {
  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'answer es obligatoria' })
  @MaxLength(CLAIM_INFO_ANSWER_MAX_LENGTH)
  answer: string;
}