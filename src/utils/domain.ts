export const DEFAULT_DOMAIN = 'incyclist.com'

/**
 * URL of a backend service: `https://<subdomain>.<domain>`
 *
 * @param domain the `DOMAIN` user setting. Without it, the Incyclist backend is used. With it, there must be
 * no fallback to the Incyclist backend: a service that this domain does not provide has to fail.
 */
export const getDomainUrl = (subdomain:string, domain?:string|null):string => `https://${subdomain}.${domain || DEFAULT_DOMAIN}`
