import { apiRequest } from '../../../api/client'

/** An API key as the portal sees it. The full key is never returned again after creation. */
export interface MerchantApiKey {
  readonly id: string
  readonly name: string
  /** Non-secret start of the key, e.g. "sd_AbCd1234". */
  readonly keyPrefix: string
  readonly createdAt: string
  readonly lastUsedAt: string | null
  readonly revokedAt: string | null
}

export interface CreatedMerchantApiKey extends MerchantApiKey {
  /** The full key. Only in the create response. */
  readonly apiKey: string
}

/** Most active keys a merchant can hold (MAX_ACTIVE_API_KEYS in the API). */
export const MAX_ACTIVE_API_KEYS = 5

/** API: /merchant/api-keys (apps/api merchant-integration). */
export const merchantApiKeysApi = {
  list: (signal?: AbortSignal): Promise<MerchantApiKey[]> =>
    apiRequest('/merchant/api-keys', { signal }),

  create: (name: string): Promise<CreatedMerchantApiKey> =>
    apiRequest('/merchant/api-keys', { method: 'POST', body: { name } }),

  revoke: (id: string): Promise<MerchantApiKey> =>
    apiRequest(`/merchant/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}
