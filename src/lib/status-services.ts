import type { CollectionEntry } from 'astro:content';

type Service = CollectionEntry<'services'>;

// The status page, the services index pill and status.json (which the prober
// reads) all use this, so a service is checked exactly when it is shown.
export function statusServices(services: Service[]): (Service & { data: { website: string } })[] {
    return services.filter((s): s is Service & { data: { website: string } } => Boolean(s.data.website));
}
