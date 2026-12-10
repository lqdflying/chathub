import { ChatErrorType } from '@lobechat/types';
import { OpenAISTTPayload } from '@lobehub/tts';
import { createOpenaiAudioTranscriptions } from '@lobehub/tts/server';

import {
  createWebApiAuthErrorResponse,
  resolveWebApiAuthFromHeader,
} from '@/app/(backend)/middleware/auth/utils';
import { createErrorResponse } from '@/utils/errorResponse';

import { createOpenAIAudioClient } from '../../openaiAudio';

export const runtime = 'nodejs';

export const preferredRegion = [
  'arn1',
  'bom1',
  'cdg1',
  'cle1',
  'cpt1',
  'dub1',
  'fra1',
  'gru1',
  'hnd1',
  'iad1',
  'icn1',
  'kix1',
  'lhr1',
  'pdx1',
  'sfo1',
  'sin1',
  'syd1',
];

export const POST = async (req: Request) => {
  let openai;

  try {
    const { payload } = await resolveWebApiAuthFromHeader(req, {
      allowProviderApiKey: true,
    });
    openai = createOpenAIAudioClient(payload);
  } catch (error) {
    if ((error as { errorType?: ChatErrorType }).errorType) {
      return createWebApiAuthErrorResponse(error);
    }

    return createErrorResponse(ChatErrorType.InternalServerError, error);
  }

  const formData = await req.formData();
  const speechBlob = formData.get('speech') as Blob;
  const optionsString = formData.get('options') as string;
  const payload = {
    options: JSON.parse(optionsString),
    speech: speechBlob,
  } as OpenAISTTPayload;

  const res = await createOpenaiAudioTranscriptions({
    openai,
    payload,
  });

  return new Response(JSON.stringify(res), {
    headers: {
      'content-type': 'application/json;charset=UTF-8',
    },
  });
};
