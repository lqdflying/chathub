import { TRPCLink, createTRPCClient, httpBatchLink, httpLink, splitLink } from '@trpc/client';
import { createTRPCReact } from '@trpc/react-query';
import { observable } from '@trpc/server/observable';
import debug from 'debug';
import { ModelProvider } from 'model-bank';
import superjson from 'superjson';

import { CHATHUB_ACCOUNT_SCOPE_HEADER } from '@/const/auth';
import {
  CHATHUB_RPC_DIAGNOSTIC_OPERATIONS,
  CHATHUB_RPC_DIAGNOSTIC_OPERATION_HEADER,
  CHATHUB_TOOLS_DIAGNOSTIC_HEADER,
  CHATHUB_TOOLS_DIAGNOSTIC_ID_PATTERN,
  type ChatHubRPCDiagnosticOperation,
} from '@/const/tools';
import type { LambdaRouter } from '@/server/routers/lambda';
import type { AccountMutationSnapshot } from '@/store/accountMutation';

import { TOOLS_DIAGNOSTIC_CONTEXT_KEY } from './tools';
import { createGuardedRPCFetch, findRPCResponseError } from './toolsResponse';

const log = debug('lobe-image:lambda-client');

type HeadersInput = ConstructorParameters<typeof Headers>[0];

type LambdaClientOptions = {
  assertAccountOwnership?: () =>
    | AccountMutationSnapshot
    | Promise<AccountMutationSnapshot>;
  fetch?: typeof fetch;
  getAuthHeaders?: () => Promise<HeadersInput>;
};

const VERIFIED_ACCOUNT_RPC_NAMESPACES = [
  'apiKey.',
  'openaiCodex.',
  'picbed.',
  'providerUsage.',
  'sandboxHub.',
  'xaiOAuth.',
] as const;

// 401 error debouncing: prevent showing multiple login notifications in short time
let last401Time = 0;
const MIN_401_INTERVAL = 5000; // 5 seconds

const diagnosticIdFromContext = (context: Record<string, unknown> | undefined) => {
  const value = context?.[TOOLS_DIAGNOSTIC_CONTEXT_KEY];
  return typeof value === 'string' && CHATHUB_TOOLS_DIAGNOSTIC_ID_PATTERN.test(value)
    ? value
    : undefined;
};

const diagnosticOperationFromContext = (
  context: Record<string, unknown> | undefined,
): ChatHubRPCDiagnosticOperation | undefined => {
  const value = context?.diagnosticOperation;
  return typeof value === 'string' &&
    CHATHUB_RPC_DIAGNOSTIC_OPERATIONS.includes(value as ChatHubRPCDiagnosticOperation)
    ? (value as ChatHubRPCDiagnosticOperation)
    : undefined;
};

const isAbortError = (error: unknown) => {
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  const cause =
    error && typeof error === 'object' ? (error as { cause?: unknown }).cause : undefined;
  const causeName =
    cause && typeof cause === 'object' ? (cause as { name?: unknown }).name : undefined;

  return (
    (error instanceof Error && error.name === 'AbortError') ||
    causeName === 'AbortError' ||
    message.includes('aborted') ||
    message.includes('signal is aborted without reason')
  );
};

const LAMBDA_FETCH_ERROR_NOTIFICATION_KEY = 'lambda-fetch-error';

const safeRPCErrorMessage = (error: unknown) => {
  const responseError = findRPCResponseError(error);
  if (!responseError) return error instanceof Error ? error.message : 'Request failed';

  const diagnosticSuffix = responseError.details.diagnosticId
    ? ` Diagnostic ID: ${responseError.details.diagnosticId}.`
    : '';
  return `The application gateway returned an unusable ${responseError.details.bodyKind} response.${diagnosticSuffix}`;
};

// Query reads that finish below HTTP 400, or never receive an error status, are
// resume or radio interrupts. SWR retries them. A received status of 400 or
// above stays visible, including a failed body read. Mutations stay visible.
const isTransientRpcTransportError = (error: unknown, operationType: string) => {
  if (operationType !== 'query') return false;

  const responseError = findRPCResponseError(error);
  if (!responseError) return false;

  const { httpStatus } = responseError.details;
  return httpStatus === undefined || httpStatus < 400;
};

// Handle Lambda RPC errors and keep invalid proxy bodies out of user-visible notifications.
const errorHandlingLink: TRPCLink<LambdaRouter> = () => {
  return ({ op, next }) =>
    observable((observer) =>
      next(op).subscribe({
        complete: () => observer.complete(),
        error: async (err) => {
          const showError = (op.context?.showNotification as boolean) ?? true;
          const responseError = findRPCResponseError(err);
          const status =
            (err.data?.httpStatus as number | undefined) ?? responseError?.details.httpStatus;

          if (showError && !isAbortError(err)) {
            try {
              if (status === 401) {
                err.meta = { ...err.meta, shouldRetry: false };
                const now = Date.now();
                if (now - last401Time > MIN_401_INTERVAL) {
                  last401Time = now;
                  const { loginRequired } =
                    await import('@/components/Error/loginRequiredNotification');
                  loginRequired.redirect();
                }
              } else if (!isTransientRpcTransportError(err, op.type)) {
                const { fetchErrorNotification } =
                  await import('@/components/Error/fetchErrorNotification');
                fetchErrorNotification.error({
                  errorMessage: safeRPCErrorMessage(err),
                  key: LAMBDA_FETCH_ERROR_NOTIFICATION_KEY,
                  status,
                });
              }
            } catch {
              // An offline browser may lack the notification chunk. Always reject the RPC.
              log('Could not display RPC error notification');
            }
          }

          observer.error(err);
        },
        next: (value) => observer.next(value),
      }),
    );
};

const defaultGetAuthHeaders = async (): Promise<HeadersInput> => {
  const { createHeaderWithAuth } = await import('@/services/_auth');

  let provider: ModelProvider = ModelProvider.OpenAI;
  log('Getting provider from store for image page: %s', location.pathname);
  if (location.pathname === '/image') {
    const { getImageStoreState } = await import('@/store/image');
    const { imageGenerationConfigSelectors } =
      await import('@/store/image/slices/generationConfig/selectors');
    provider = imageGenerationConfigSelectors.provider(getImageStoreState()) as ModelProvider;
    log('Getting provider from store for image page: %s', provider);
  }

  const headers = await createHeaderWithAuth({ provider });
  log('Headers: %O', headers);
  return headers;
};

const defaultAssertAccountOwnership = async (): Promise<AccountMutationSnapshot> => {
  const [{ captureSensitiveAccountMutationSnapshot }, { useUserStore }] = await Promise.all([
    import('@/store/accountMutation'),
    import('@/store/user'),
  ]);
  const snapshot = captureSensitiveAccountMutationSnapshot(useUserStore.getState());

  if (!snapshot) {
    throw new DOMException('user state ownership is not initialized', 'AbortError');
  }

  return snapshot;
};

const requiresVerifiedAccountOwnership = (path: string): boolean =>
  VERIFIED_ACCOUNT_RPC_NAMESPACES.some((namespace) => path.startsWith(namespace));

const createLambdaLinks = ({
  assertAccountOwnership = defaultAssertAccountOwnership,
  fetch: customFetch,
  getAuthHeaders = defaultGetAuthHeaders,
}: LambdaClientOptions = {}) => {
  const fetchImpl = customFetch || globalThis.fetch.bind(globalThis);
  const guardedFetch = createGuardedRPCFetch(fetchImpl);
  const noStoreFetch: typeof fetch = (input, init) =>
    guardedFetch(input, { ...init, cache: 'no-store' });

  const headersForDiagnostics = async (
    diagnosticId?: string,
    diagnosticOperation?: ChatHubRPCDiagnosticOperation,
  ) => {
    const headers = new Headers(await getAuthHeaders());
    if (diagnosticId) headers.set(CHATHUB_TOOLS_DIAGNOSTIC_HEADER, diagnosticId);
    if (diagnosticOperation) {
      headers.set(CHATHUB_RPC_DIAGNOSTIC_OPERATION_HEADER, diagnosticOperation);
    }
    return Object.fromEntries(headers.entries());
  };

  const isolatedLink = httpLink<LambdaRouter>({
    fetch: noStoreFetch,
    headers: ({ op }) =>
      headersForDiagnostics(
        diagnosticIdFromContext(op.context),
        diagnosticOperationFromContext(op.context),
      ),
    transformer: superjson,
    url: '/trpc/lambda',
  });

  const verifiedAccountLink = httpLink<LambdaRouter>({
    fetch: noStoreFetch,
    headers: async ({ op }) => {
      const accountMutationSnapshot = await assertAccountOwnership();
      const headers = new Headers(
        await headersForDiagnostics(
          diagnosticIdFromContext(op.context),
          diagnosticOperationFromContext(op.context),
        ),
      );
      headers.set(CHATHUB_ACCOUNT_SCOPE_HEADER, accountMutationSnapshot.scope);

      return Object.fromEntries(headers.entries());
    },
    transformer: superjson,
    url: '/trpc/lambda',
  });

  const batchedLink = httpBatchLink<LambdaRouter>({
    fetch: noStoreFetch,
    headers: ({ opList }) =>
      headersForDiagnostics(
        opList.map((op) => diagnosticIdFromContext(op.context)).find(Boolean),
        opList.map((op) => diagnosticOperationFromContext(op.context)).find(Boolean),
      ),
    maxURLLength: 2083,
    transformer: superjson,
    url: '/trpc/lambda',
  });

  return [
    errorHandlingLink,
    splitLink({
      condition: (op) => requiresVerifiedAccountOwnership(op.path),
      false: splitLink({
        // Keep remote catalog latency out of chat reads and let Stop cancel inline summaries.
        condition: (op) =>
          op.path === 'market.getPluginList' ||
          op.path === 'topic.summarizeMemoryCompaction' ||
          !!diagnosticIdFromContext(op.context),
        false: batchedLink,
        true: isolatedLink,
      }),
      true: verifiedAccountLink,
    }),
  ];
};

export const createLambdaClient = (options: LambdaClientOptions = {}) =>
  createTRPCClient<LambdaRouter>({ links: createLambdaLinks(options) });

const links = createLambdaLinks();

export const lambdaClient = createTRPCClient<LambdaRouter>({ links });

export const lambdaQuery = createTRPCReact<LambdaRouter>();

export const lambdaQueryClient = lambdaQuery.createClient({ links });
