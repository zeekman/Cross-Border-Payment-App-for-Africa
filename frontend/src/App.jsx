import React, { useEffect, useState, Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import { AuthProvider, useAuth, logoutState } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { CurrencyProvider } from "./context/CurrencyContext";
import { WalletProvider } from "./context/WalletContext";
import { DataSaverProvider, useDataSaver } from "./context/DataSaverContext";
import OfflineBanner from "./components/OfflineBanner";

import Welcome from "./pages/Welcome";
import Login from "./pages/Login";
import Register from "./pages/Register";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import VerifyEmail from "./pages/VerifyEmail";
import { ConfirmProvider } from "./context/ConfirmContext";
import Dashboard from "./pages/Dashboard";
import SendMoney from "./pages/SendMoney";
import ReceiveMoney from "./pages/ReceiveMoney";
import RequestMoney from "./pages/RequestMoney";
import TransactionHistory from "./pages/TransactionHistory";
import TransactionDetail from "./pages/TransactionDetail";
import Profile from "./pages/Profile";
import NotFound from "./pages/NotFound";
import Layout from "./components/Layout";
import AppLock from "./components/AppLock";
import ErrorBoundary from "./components/ErrorBoundary";
import UpdateBanner from "./components/UpdateBanner";

// Code-split large pages
const Analytics = React.lazy(() => import("./pages/Analytics"));
const Ramp = React.lazy(() => import("./pages/Ramp"));
const Swap = React.lazy(() => import("./pages/Swap"));
const BatchPayment = React.lazy(() => import("./pages/BatchPayment"));
const AdminDashboard = React.lazy(() => import("./pages/AdminDashboard"));
const AdminLayout = React.lazy(() => import("./pages/admin/AdminLayout"));
const AdminKycReview = React.lazy(() => import("./pages/admin/AdminKycReview"));
const AdminFees = React.lazy(() => import("./pages/admin/AdminFees"));
const AdminFraudRules = React.lazy(() => import("./pages/admin/AdminFraudRules"));
const AdminAml = React.lazy(() => import("./pages/admin/AdminAml"));
const AdminCorridors = React.lazy(() => import("./pages/admin/AdminCorridors"));
const AdminMonitoring = React.lazy(() => import("./pages/admin/AdminMonitoring"));
const AdminAuditLog = React.lazy(() => import("./pages/admin/AdminAuditLog"));
const AdminGeoDenials = React.lazy(() => import("./pages/admin/AdminGeoDenials"));
const AdminSupport = React.lazy(() => import("./pages/admin/AdminSupport"));
const Disputes = React.lazy(() => import("./pages/Disputes"));
const OpenDispute = React.lazy(() => import("./pages/OpenDispute"));
const DisputeDetail = React.lazy(() => import("./pages/DisputeDetail"));
const AgentQueue = React.lazy(() => import("./pages/agent/AgentQueue"));
const AgentEscrowDetail = React.lazy(() => import("./pages/agent/AgentEscrowDetail"));
const AgentEarnings = React.lazy(() => import("./pages/agent/AgentEarnings"));

// #1711: remaining heavy routes are code-split too.
const SaveMoney = React.lazy(() => import("./pages/SaveMoney"));
const ScheduledPayments = React.lazy(() => import("./pages/ScheduledPayments"));
const KYCVerification = React.lazy(() => import("./pages/KYCVerification"));
const BusinessSettings = React.lazy(() => import("./pages/BusinessSettings"));
const Webhooks = React.lazy(() => import("./pages/Webhooks"));
const Referrals = React.lazy(() => import("./pages/Referrals"));
const Sessions = React.lazy(() => import("./pages/Sessions"));
const Escrow = React.lazy(() => import("./pages/Escrow"));
const SupportTicket = React.lazy(() => import("./pages/SupportTicket"));

// Route module loaders, reused for idle/hover prefetching.
const routeLoaders = {
  "/save": () => import("./pages/SaveMoney"),
  "/scheduled": () => import("./pages/ScheduledPayments"),
  "/kyc": () => import("./pages/KYCVerification"),
  "/business": () => import("./pages/BusinessSettings"),
  "/webhooks": () => import("./pages/Webhooks"),
  "/referrals": () => import("./pages/Referrals"),
  "/sessions": () => import("./pages/Sessions"),
  "/escrow": () => import("./pages/Escrow"),
  "/analytics": () => import("./pages/Analytics"),
  "/batch-payments": () => import("./pages/BatchPayment"),
  "/ramp": () => import("./pages/Ramp"),
  "/swap": () => import("./pages/Swap"),
  "/disputes": () => import("./pages/Disputes"),
};

const prefetched = new Set();

/**
 * Prefetch a route chunk once. Never runs when Data Saver is on, so users on
 * prepaid data / 2G-3G connections only download a chunk when they open it.
 */
function prefetchRoute(path, dataSaver) {
  if (dataSaver) return;
  const loader = routeLoaders[path];
  if (!loader || prefetched.has(path)) return;
  prefetched.add(path);
  loader().catch(() => prefetched.delete(path));
}

// Prefetch the most likely next routes once the browser is idle.
function useIdlePrefetch(paths, dataSaver) {
  useEffect(() => {
    if (dataSaver) return undefined;
    const run = () => paths.forEach((p) => prefetchRoute(p, dataSaver));
    if (typeof window === "undefined") return undefined;
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run, { timeout: 3000 });
      return () => window.cancelIdleCallback?.(id);
    }
    const id = setTimeout(run, 1500);
    return () => clearTimeout(id);
  }, [paths, dataSaver]);
}

const LoadingFallback = () => (
  <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-950">
    <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
  </div>
);

function PrivateRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading)
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-950 transition-colors duration-200" role="status" aria-label="Loading">
        <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  if (!user) {
    if (logoutState.active) return null;
    sessionStorage.setItem('afripay_redirect', location.pathname + location.search);
    return <Navigate to="/login" replace />;
  }
  // Onboarding is a per-account prerequisite — incomplete users must finish it first.
  if (user.onboarding_completed === false) {
    return <Navigate to="/" replace />;
  }
  return children;
}

// Agent portal: only accounts with the `agent` role may enter /agent/*.
function AgentRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingFallback />;
  if (!user || user.role !== "agent") {
    return <Navigate to="/dashboard" replace />;
  }
  return children;
}

function AdminRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingFallback />;
  if (!user || user.role !== "admin") {
    return <Navigate to="/dashboard" replace />;
  }
  return children;
}

// Admin-only lazy boundary: the admin chunk is only requested once the user is
// confirmed to be an admin, so non-admins never download admin bundle code.
function AdminLazy({ loader, children }) {
  const { user, loading } = useAuth();
  const isAdmin = !loading && !!user && user.role === "admin";
  const LazyComponent = isAdmin && loader ? React.lazy(loader) : null;
  if (!isAdmin) return null;
  return (
    <Suspense fallback={<LoadingFallback />}>
      {LazyComponent ? <LazyComponent /> : children}
    </Suspense>
  );
}

function PublicRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  return user ? <Navigate to="/dashboard" replace /> : children;
}

// Route for the Welcome/onboarding screen: shown to logged-out visitors and to
// logged-in users whose account hasn't completed onboarding yet. Users who have
// completed onboarding are sent straight to the dashboard.
function OnboardingRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user && user.onboarding_completed !== false) {
    return <Navigate to="/dashboard" replace />;
  }
  return children;
}

function AppRoutes() {
  const location = useLocation();
  const { dataSaver } = useDataSaver();

  // Warm the chunks a user is most likely to open next, on idle only.
  useIdlePrefetch(
    ["/send", "/receive", "/history", "/analytics", "/scheduled", "/save"],
    dataSaver
  );

  return (
    <ErrorBoundary key={location.pathname}>
      <Routes>
        <Route
          path="/"
          element={
            <OnboardingRoute>
              <Welcome />
            </OnboardingRoute>
          }
        />
        <Route
          path="/login"
          element={
            <PublicRoute>
              <Login />
            </PublicRoute>
          }
        />
        <Route
          path="/register"
          element={
            <PublicRoute>
              <Register />
            </PublicRoute>
          }
        />
        <Route
          path="/forgot-password"
          element={
            <PublicRoute>
              <ForgotPassword />
            </PublicRoute>
          }
        />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/verify-email-change" element={<VerifyEmail change />} />
        <Route
          path="/reset-password"
          element={
            <PublicRoute>
              <ResetPassword />
            </PublicRoute>
          }
        />
        <Route
          path="/"
          element={
            <PrivateRoute>
              {/* FE-214: idle auto-lock covers the whole authenticated shell. */}
              <AppLock>
                <Layout />
              </AppLock>
            </PrivateRoute>
          }
        >
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="send" element={<SendMoney />} />
          <Route path="batch-payments" element={<Suspense fallback={<LoadingFallback />}><BatchPayment /></Suspense>} />
          <Route path="receive" element={<ReceiveMoney />} />
          <Route path="save" element={<SaveMoney />} />
          <Route path="request" element={<RequestMoney />} />
          <Route path="scheduled" element={<ScheduledPayments />} />
          <Route path="history" element={<TransactionHistory />} />
          <Route path="history/:id" element={<TransactionDetail />} />
          <Route path="analytics" element={<Suspense fallback={<LoadingFallback />}><Analytics /></Suspense>} />
          <Route path="profile" element={<Profile />} />
          <Route path="support/:id" element={<SupportTicket />} />
          <Route path="sessions" element={<Sessions />} />
          <Route path="kyc" element={<KYCVerification />} />
          <Route path="webhooks" element={<Webhooks />} />
          <Route path="business" element={<BusinessSettings />} />
          <Route path="ramp" element={<Suspense fallback={<LoadingFallback />}><Ramp /></Suspense>} />
          <Route path="swap" element={<Suspense fallback={<LoadingFallback />}><Swap /></Suspense>} />
          <Route path="referrals" element={<Referrals />} />
          <Route path="escrow" element={<Escrow />} />
          <Route path="disputes" element={<Suspense fallback={<LoadingFallback />}><Disputes /></Suspense>} />
          <Route path="disputes/new" element={<Suspense fallback={<LoadingFallback />}><OpenDispute /></Suspense>} />
          <Route path="disputes/:id" element={<Suspense fallback={<LoadingFallback />}><DisputeDetail /></Suspense>} />
          <Route path="agent" element={<AgentRoute><Suspense fallback={<LoadingFallback />}><AgentQueue /></Suspense></AgentRoute>} />
          <Route path="agent/escrows/:id" element={<AgentRoute><Suspense fallback={<LoadingFallback />}><AgentEscrowDetail /></Suspense></AgentRoute>} />
          <Route path="agent/earnings" element={<AgentRoute><Suspense fallback={<LoadingFallback />}><AgentEarnings /></Suspense></AgentRoute>} />
          <Route
            path="admin"
            element={
              <AdminRoute>
                <Suspense fallback={<LoadingFallback />}>
                  <AdminDashboard />
                </Suspense>
              </AdminRoute>
            }
          />
          <Route
            path="admin"
            element={
              <AdminRoute>
                <AdminLazy loader={() => import("./pages/admin/AdminLayout")} />
              </AdminRoute>
            }
          >
            <Route
              path="kyc"
              element={<AdminLazy loader={() => import("./pages/admin/AdminKycReview")} />}
            />
            <Route
              path="fees"
              element={<AdminLazy loader={() => import("./pages/admin/AdminFees")} />}
            />
            <Route
              path="fraud-rules"
              element={<AdminLazy loader={() => import("./pages/admin/AdminFraudRules")} />}
            />
            <Route
              path="aml"
              element={<AdminLazy loader={() => import("./pages/admin/AdminAml")} />}
            />
            <Route
              path="corridors"
              element={<AdminLazy loader={() => import("./pages/admin/AdminCorridors")} />}
            />
            <Route
              path="monitoring"
              element={<AdminLazy loader={() => import("./pages/admin/AdminMonitoring")} />}
            />
            <Route
              path="audit-log"
              element={<AdminLazy loader={() => import("./pages/admin/AdminAuditLog")} />}
            />
            <Route
              path="geo-denials"
              element={<AdminLazy loader={() => import("./pages/admin/AdminGeoDenials")} />}
            />
            <Route
              path="support"
              element={<AdminLazy loader={() => import("./pages/admin/AdminSupport")} />}
            />
            <Route
              path="approvals"
              element={<AdminLazy loader={() => import("./pages/admin/AdminApprovals")} />}
            />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </ErrorBoundary>
  );
}

export default function App() {
  return (
    <>
      <AuthProvider>
        <ThemeProvider>
          <CurrencyProvider>
          <WalletProvider>
          <DataSaverProvider>
          <BrowserRouter>
            <Toaster
              position="top-center"
              toastOptions={{
                style: { background: "#1e293b", color: "#fff", border: "1px solid #334155" },
              }}
              containerProps={{
                "aria-live": "polite",
                "aria-atomic": "true",
              }}
            />
            <ConfirmProvider>
              <AppRoutes />
            </ConfirmProvider>
            <OfflineBanner />
            <UpdateBanner />
          </BrowserRouter>
          </DataSaverProvider>
          </WalletProvider>
          </CurrencyProvider>
        </ThemeProvider>
      </AuthProvider>
    </>
  );
}
