import React, { Suspense, useEffect } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

const NAV_ITEMS = [
  { to: '/admin', label: 'Overview', end: true },
  { to: '/admin/kyc', label: 'KYC' },
  { to: '/admin/fees', label: 'Fees' },
  { to: '/admin/fraud-rules', label: 'Fraud rules' },
  { to: '/admin/aml', label: 'AML' },
  { to: '/admin/corridors', label: 'Corridors' },
  { to: '/admin/monitoring', label: 'Monitoring cases' },
  { to: '/admin/audit-log', label: 'Audit log' },
  { to: '/admin/geo-denials', label: 'Geo denials' },
  { to: '/admin/support', label: 'Support' },
  { to: '/admin/approvals', label: 'Approvals' },
];

function isAdminUser(user) {
  if (!user) return false;
  const role = user.role || user.userRole;
  if (typeof role === 'string') return role.toLowerCase() === 'admin';
  if (Array.isArray(user.roles)) {
    return user.roles.some((r) => String(r).toLowerCase() === 'admin');
  }
  return false;
}

function AdminSectionFallback() {
  return (
    <div className="admin-section-loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>Loading admin section…</span>
    </div>
  );
}

export default function AdminLayout() {
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const admin = isAdminUser(user);

  useEffect(() => {
    if (!loading && !admin) {
      navigate('/dashboard', {
        replace: true,
        state: { from: location.pathname, error: 'Admin access required.' },
      });
    }
  }, [loading, admin, navigate, location.pathname]);

  if (loading) {
    return (
      <div className="admin-layout admin-layout--loading" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <span>Checking permissions…</span>
      </div>
    );
  }

  if (!admin) {
    return (
      <div className="admin-layout admin-layout--denied" role="alert">
        <h1>Access denied</h1>
        <p>You do not have permission to view the admin area.</p>
        <Link to="/dashboard">Return to dashboard</Link>
      </div>
    );
  }

  return (
    <div className="admin-layout">
      <header className="admin-layout__header">
        <h1 className="admin-layout__title">Admin</h1>
        <nav className="admin-layout__nav" aria-label="Admin sections">
          <ul>
            {NAV_ITEMS.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `admin-layout__nav-link${isActive ? ' admin-layout__nav-link--active' : ''}`
                  }
                >
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <main className="admin-layout__content">
        <Suspense fallback={<AdminSectionFallback />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}