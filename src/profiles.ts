export const internalStandard = {
  id: "FGT-BL-001",
  version: "0.4",
  state: "Khuyến nghị cho thiết bị mới",
};

export const profiles = [
  {
    id: "standard",
    label: "Baseline khuyến nghị",
    timezone: "manual",
    idleMinutes: "5",
    tls: "modern",
    lockoutAttempts: 3,
    lockoutSeconds: 60,
    passwordLength: 14,
    localLogDays: 30,
  },
];

export const timezoneOptions = [
  { value: "manual", label: "Giữ múi giờ trên thiết bị" },
  { value: "utc", label: "UTC (UTC+00:00)", legacy: "80", iana: '"UTC"' },
  { value: "vietnam", label: "Việt Nam (UTC+07:00)", legacy: "53", iana: '"Asia/Ho_Chi_Minh"' },
];

// FortiOS changed from numeric timezone codes to the IANA database in 7.4.2.
export function fortiTimezone(version: string, value: string) {
  const option = timezoneOptions.find((item) => item.value === value);
  if (!option || !("iana" in option)) return;
  if (version === "7.2.13") return option.legacy;
  if (["7.4.12", "7.6.6", "7.6.7", "7.6.8", "8.0.0"].includes(version)) return option.iana;
}
