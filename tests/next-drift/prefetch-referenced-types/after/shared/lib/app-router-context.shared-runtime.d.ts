export interface NavigateOptions {
    scroll?: boolean;
}
export interface PrefetchOptions {
    kind?: 'auto' | 'full' | 'shell' | 'prefetch' | 'navigation';
    onInvalidate?: () => void;
}
export interface AppRouterInstance {
    back(): void;
    forward(): void;
    refresh(): void;
    push(href: string, options?: NavigateOptions): void;
    replace(href: string, options?: NavigateOptions): void;
    prefetch(href: string, options?: PrefetchOptions): void;
}
