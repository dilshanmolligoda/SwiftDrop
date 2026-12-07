import { useCallback, useEffect, useRef, useState } from 'react'

const TOAST_DURATION_MS = 3000

export function useMerchantToast() {
  const [toast, setToast] = useState<string | null>(null)
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null)

  const dismissToast = useCallback(() => {
    if (timeout.current) clearTimeout(timeout.current)
    timeout.current = null
    setToast(null)
  }, [])

  const showToast = useCallback((message: string) => {
    if (timeout.current) clearTimeout(timeout.current)
    setToast(message)
    timeout.current = setTimeout(() => {
      setToast(null)
      timeout.current = null
    }, TOAST_DURATION_MS)
  }, [])

  useEffect(
    () => () => {
      if (timeout.current) clearTimeout(timeout.current)
    },
    [],
  )

  return { toast, showToast, dismissToast }
}
