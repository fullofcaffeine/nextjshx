type Url = string;
type InternalLinkProps = {
    href: Url;
    replace?: boolean;
    scroll?: boolean;
    prefetch?: boolean | 'auto' | null;
};
export interface LinkProps<RouteInferType = any> extends InternalLinkProps {
}
export {};
