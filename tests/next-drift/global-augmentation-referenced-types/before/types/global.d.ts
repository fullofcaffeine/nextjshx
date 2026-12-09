interface Window {
  __NEXT_DEV_INDICATOR_POSITION?: 'top-left' | 'top-right'
}

interface NextFetchRequestConfig {
  revalidate?: number | false
  tags?: string[]
}

interface RequestInit {
  next?: NextFetchRequestConfig | undefined
}
