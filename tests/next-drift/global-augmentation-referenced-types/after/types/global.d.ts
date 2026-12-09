interface Window {
  __NEXT_DEV_INDICATOR_POSITION?: 'top-left' | 'top-right' | 'bottom-left'
}

interface NextFetchRequestConfig {
  revalidate?: number | false
  tags?: string[]
  expire?: number
}

interface RequestInit {
  next?: NextFetchRequestConfig | undefined
}
