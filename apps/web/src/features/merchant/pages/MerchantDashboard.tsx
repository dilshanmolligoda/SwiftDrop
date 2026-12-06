import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertTriangle,
  Bell,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Home,
  MapPin,
  PackageCheck,
  X,
} from 'lucide-react'
import { apiRequest } from '../../../api/client'
import { env } from '../../../lib/env'
import { MerchantSidebar } from '../components/MerchantSidebar'
import {
  MERCHANT_ORDER_STATUS_LABELS,
  type MerchantOrderStatus,
} from '../order-status'
import { useMerchantToast } from '../useMerchantToast'
import styles from './MerchantDashboard.module.css'

interface AuthenticatedUser {
  id: string
  email: string
  fullName: string
  role: 'CUSTOMER' | 'MERCHANT' | 'COURIER' | 'DISPATCHER' | 'ADMIN'
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED'
}

interface MerchantOrder {
  id: string
  reference: string
  trackingNumber: string
  recipient: string
  destination: string
  status: MerchantOrderStatus
  failedDeliveryAttempts: number
  updatedAt: string
}

interface MerchantDashboardResponse {
  reportingPeriod: { month: number; year: number }
  metrics: {
    activeDeliveries: number
    deliveredThisMonth: number
    needsAttention: number
  }
  recentOrders: MerchantOrder[]
}

const statusClasses: Record<MerchantOrderStatus, string> = {
  AWAITING_PICKUP: 'statusAwaiting',
  OUT_FOR_DELIVERY: 'statusOutForDelivery',
  IN_TRANSIT: 'statusInTransit',
  PICKED_UP: 'statusPickedUp',
  DELIVERY_FAILED: 'statusFailed',
  DELIVERED: 'statusDelivered',
}

function getInitials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

function formatMonth() {
  return new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }).format(new Date())
}

function formatUpdatedAt(value: string) {
  const updatedAt = new Date(value)
  const elapsedMinutes = Math.floor((Date.now() - updatedAt.getTime()) / 60000)

  if (elapsedMinutes < 1) return 'Just now'
  if (elapsedMinutes < 60) return `${elapsedMinutes} min ago`
  if (elapsedMinutes < 24 * 60) return `${Math.floor(elapsedMinutes / 60)} hour${Math.floor(elapsedMinutes / 60) === 1 ? '' : 's'} ago`
  if (elapsedMinutes < 48 * 60) return 'Yesterday'
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(updatedAt)
}

export default function MerchantDashboard() {
  const navigate = useNavigate()
  const [user, setUser] = useState<AuthenticatedUser | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const [dashboardData, setDashboardData] = useState<MerchantDashboardResponse | null>(null)
  const [orders, setOrders] = useState<MerchantOrder[]>([])
  const { toast, showToast, dismissToast } = useMerchantToast()
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false)
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false)

  useEffect(() => {
    let isMounted = true

    const checkSession = async () => {
      setIsLoading(true)
      setLoadError(null)

      try {
        const response = await fetch(`${env.apiBaseUrl}/auth/me`, {
          method: 'GET',
          credentials: 'include',
        })

        if (!isMounted) return

        if (response.status === 401) {
          navigate('/login', { replace: true })
          return
        }

        if (!response.ok) {
          throw new Error('We could not load your merchant account. Please try again.')
        }

        const userProfile = (await response.json()) as AuthenticatedUser
        if (!isMounted) return

        if (userProfile.approvalStatus === 'PENDING' || userProfile.approvalStatus === 'REJECTED') {
          navigate('/application-status', { replace: true })
          return
        }

        setUser(userProfile)
      } catch (error: unknown) {
        if (isMounted) {
          setLoadError(
            error instanceof TypeError
              ? 'Unable to reach SwiftDrop. Check that the API is running and try again.'
              : error instanceof Error
                ? error.message
                : 'Unable to connect to SwiftDrop. Check your connection and try again.',
          )
        }
      } finally {
        if (isMounted) setIsLoading(false)
      }
    }

    void checkSession()
    return () => {
      isMounted = false
    }
  }, [navigate, retryCount])

  useEffect(() => {
    if (!user) return

    const controller = new AbortController()
    const loadDashboard = async () => {
      try {
        const dashboard = await apiRequest<MerchantDashboardResponse>('/merchant/dashboard', {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return

        setDashboardData(dashboard)
        setOrders(dashboard.recentOrders)
      } catch (error: unknown) {
        if (controller.signal.aborted) return
        setLoadError(error instanceof Error ? error.message : 'Unable to load your merchant dashboard.')
      }
    }

    void loadDashboard()
    return () => controller.abort()
  }, [user])

  const recentOrders = useMemo(
    () =>
      orders.slice(0, 3).map((order) => ({
        ...order,
        statusClass: statusClasses[order.status],
        updated: formatUpdatedAt(order.updatedAt),
      })),
    [orders],
  )

  const merchantName = user?.fullName || 'Merchant account'
  const initials = getInitials(merchantName) || 'M'

  const handleLogout = async () => {
    try {
      await fetch(`${env.apiBaseUrl}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
      })
    } catch (error: unknown) {
      console.error('Unable to complete the merchant logout request.', error)
    } finally {
      navigate('/login', { replace: true })
    }
  }

  const handleNavigation = (action: 'dashboard' | 'orders' | 'track' | 'pricing' | 'connections' | 'settings' | 'coming-soon', label: string) => {
    if (action === 'orders') {
      navigate('/merchant/orders')
      return
    }
    if (action === 'track') {
      navigate('/merchant/track')
      return
    }
    if (action === 'pricing') {
      navigate('/merchant/pricing')
      return
    }
    if (action === 'connections') {
      navigate('/merchant/connections')
      return
    }
    if (action === 'settings') {
      navigate('/merchant/settings')
      return
    }

    if (action === 'dashboard') {
      window.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }

    showToast(`${label} will be available when that merchant feature is ready.`)
  }

  const handleViewAllOrders = () => {
    navigate('/merchant/orders')
  }

  if (isLoading) {
    return (
      <main className={styles.fullPageState} aria-label="Loading merchant dashboard">
        <div className={styles.loadingCard}>
          <div className={styles.spinner} aria-hidden="true" />
          <p>Loading your dashboard…</p>
        </div>
      </main>
    )
  }

  if (loadError) {
    return (
      <main className={styles.fullPageState}>
        <section className={styles.errorCard} role="alert">
          <div className={styles.errorIcon}>
            <AlertTriangle size={22} aria-hidden="true" />
          </div>
          <h1>Dashboard unavailable</h1>
          <p>{loadError}</p>
          <button type="button" className={styles.primaryButton} onClick={() => setRetryCount((count) => count + 1)}>
            Try again
          </button>
          <button type="button" className={styles.textButton} onClick={() => void handleLogout()}>
            Sign out
          </button>
        </section>
      </main>
    )
  }

  return (
    <div className={styles.dashboard}>
      <MerchantSidebar
        merchantName={merchantName}
        onLogout={() => void handleLogout()}
        onAction={handleNavigation}
        onCreateDelivery={() => showToast('Delivery creation will be available when the merchant order service is ready.')}
      />

      <main className={styles.main}>
        <header className={styles.topbar}>
          <div className={styles.breadcrumb}>
            <Home size={14} aria-hidden="true" />
            <ChevronRight size={13} aria-hidden="true" />
            <span>Dashboard</span>
          </div>

          <div className={styles.topbarActions}>
            <div className={styles.popoverAnchor}>
              <button
                type="button"
                className={styles.iconButton}
                aria-label="Notifications"
                aria-expanded={isNotificationsOpen}
                onClick={() => setIsNotificationsOpen((isOpen) => !isOpen)}
              >
                <Bell size={17} aria-hidden="true" />
                <span className={styles.notificationDot} />
              </button>
              {isNotificationsOpen && (
                <div className={styles.notificationPopover} role="status">
                  <strong>You’re all caught up</strong>
                  <span>New delivery updates will appear here.</span>
                </div>
              )}
            </div>

            <button
              type="button"
              className={styles.topbarAccount}
              aria-expanded={isAccountMenuOpen}
              onClick={() => setIsAccountMenuOpen((isOpen) => !isOpen)}
            >
              <span className={styles.avatar}>{initials}</span>
              <span>{merchantName}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className={styles.content}>
          <section className={styles.pageHeading}>
            <div>
              <h1>Dashboard</h1>
              <p>Monitor your orders and delivery progress.</p>
            </div>
          </section>

          <section className={styles.metrics} aria-label="Delivery summary">
            <article className={styles.metricCard}>
              <span className={`${styles.metricIcon} ${styles.metricIconGreen}`}>
                <Box size={19} aria-hidden="true" />
              </span>
              <div>
                <p>Active deliveries</p>
                <strong>{dashboardData?.metrics.activeDeliveries ?? 0}</strong>
                <span>All active orders</span>
              </div>
            </article>
            <article className={styles.metricCard}>
              <span className={`${styles.metricIcon} ${styles.metricIconGreen}`}>
                <CheckCircle2 size={19} aria-hidden="true" />
              </span>
              <div>
                <p>Delivered this month</p>
                <strong>{dashboardData?.metrics.deliveredThisMonth ?? 0}</strong>
                  <span>{dashboardData ? `${new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }).format(new Date(dashboardData.reportingPeriod.year, dashboardData.reportingPeriod.month - 1))}` : formatMonth()}</span>
              </div>
            </article>
            <article className={styles.metricCard}>
              <span className={`${styles.metricIcon} ${styles.metricIconAmber}`}>
                <AlertTriangle size={19} aria-hidden="true" />
              </span>
              <div>
                <p>Needs attention</p>
                <strong>{dashboardData?.metrics.needsAttention ?? 0}</strong>
                <span>Failed delivery attempts</span>
              </div>
            </article>
          </section>

          <section className={styles.ordersCard} id="recent-orders" aria-labelledby="orders-heading">
            <div className={styles.ordersHeader}>
              <div>
                <h2 id="orders-heading">Recent orders</h2>
                {recentOrders.length > 0 && (
                  <p className={styles.recentOrdersCount}>
                    Showing {recentOrders.length} recent orders.
                  </p>
                )}
              </div>
              <button type="button" className={styles.viewAllButton} onClick={handleViewAllOrders}>
                View all orders
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>

            <div className={styles.recentOrderList}>
              {recentOrders.map((order) => (
                <button
                  key={order.reference}
                  type="button"
                  className={styles.recentOrderCard}
                  onClick={() => navigate(`/merchant/track/${order.trackingNumber}`)}
                >
                  <span className={styles.recentOrderIcon}>
                    <Box size={18} aria-hidden="true" />
                  </span>
                  <span className={styles.recentOrderBody}>
                    <span className={styles.recentOrderHeading}>
                      <strong>{order.reference}</strong>
                      <span>{order.trackingNumber}</span>
                    </span>
                    <span className={styles.recentOrderRecipient}>{order.recipient}</span>
                    <span className={styles.recentOrderDestination}>
                      <MapPin size={13} aria-hidden="true" />
                      {order.destination}
                    </span>
                  </span>
                  <span className={styles.recentOrderMeta}>
                    <span className={`${styles.statusBadge} ${styles[order.statusClass]}`}>
                      {MERCHANT_ORDER_STATUS_LABELS[order.status]}
                    </span>
                    <time dateTime={order.updatedAt}>Updated {order.updated}</time>
                  </span>
                  <ChevronRight className={styles.recentOrderArrow} size={16} aria-hidden="true" />
                </button>
              ))}
            </div>

            {recentOrders.length === 0 && (
              <div className={styles.emptyState}>
                <PackageCheck size={20} aria-hidden="true" />
                <strong>No recent orders</strong>
                <span>Recent orders will appear here when available.</span>
              </div>
            )}
          </section>
        </div>
      </main>

      {toast && (
        <div className={styles.toast} role="status">
          <span>{toast}</span>
          <button type="button" aria-label="Dismiss message" onClick={dismissToast}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}

    </div>
  )
}
