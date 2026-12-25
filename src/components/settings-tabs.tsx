import { Tabs } from './ui';

export const SettingsTabs = ({ on }: { on: 'organisation' | 'people' | 'departments' | 'connections' }) => <Tabs label="Settings" on={on} items={[{ key: 'organisation', href: '/settings', label: 'Organisation' }, { key: 'people', href: '/settings/people', label: 'People' }, { key: 'departments', href: '/settings/departments', label: 'Departments' }, { key: 'connections', href: '/settings/connections', label: 'Connections' }]} />;
