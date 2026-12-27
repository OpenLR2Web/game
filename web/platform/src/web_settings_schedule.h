#pragma once

namespace openlr2_web {

// Rate-limits native settings snapshots at a completed main-loop checkpoint.
// The first checkpoint establishes the clock; later saves are never requested
// more often than the configured interval, even when the loop runs at 60 Hz.
class SettingsSaveThrottle {
public:
	constexpr explicit SettingsSaveThrottle(double intervalMs = 2000.0) : intervalMs_(intervalMs) {}

	bool due(double nowMs)
	{
		if (lastMs_ < 0.0 || nowMs < lastMs_) {
			lastMs_ = nowMs;
			return false;
		}
		if (nowMs - lastMs_ < intervalMs_) return false;
		lastMs_ = nowMs;
		return true;
	}

private:
	double intervalMs_;
	double lastMs_ = -1.0;
};

} // namespace openlr2_web
