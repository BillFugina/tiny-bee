import { env } from '../env.js'
import { geoapifyAddressSearch, type AddressSearch } from './address.js'

let built: { key: string; search: AddressSearch } | undefined

/**
 * Address search when GEOAPIFY_API_KEY is set, built once per function
 * instance. Null otherwise, and the exact-address option stays hidden.
 */
export function configuredAddressSearch(): AddressSearch | null {
  let key: string | undefined
  try {
    key = env().GEOAPIFY_API_KEY
  } catch {
    return null // Misconfigured env shows up elsewhere.
  }
  if (!key) return null
  if (built && built.key === key) return built.search
  const search = geoapifyAddressSearch(key)
  built = { key, search }
  return search
}
