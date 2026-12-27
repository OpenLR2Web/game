#pragma once

#include <cstddef>
#include <cstdint>

namespace openlr2_web {

// Time/size bounded batches for cooperative work on the browser main thread.
// The caller checks after each atomic item, so one item itself is the minimum
// preemption unit and must also have a practical input-size bound.
class PreviewWorkBudget {
public:
	explicit PreviewWorkBudget(std::uint32_t maxItems, std::size_t maxBytes, double maxMilliseconds)
		: maxItems_(maxItems ? maxItems : 1), maxBytes_(maxBytes ? maxBytes : 1),
		  maxMilliseconds_(maxMilliseconds > 0.0 ? maxMilliseconds : 0.001) {}

	void begin(double nowMilliseconds) {
		items_ = 0;
		bytes_ = 0;
		startedAt_ = nowMilliseconds;
	}

	bool afterItem(std::size_t bytes, double nowMilliseconds) {
		++items_;
		bytes_ += bytes;
		return items_ >= maxItems_ || bytes_ >= maxBytes_ ||
			nowMilliseconds - startedAt_ >= maxMilliseconds_;
	}

	std::uint32_t items() const { return items_; }
	std::size_t bytes() const { return bytes_; }

private:
	std::uint32_t maxItems_;
	std::size_t maxBytes_;
	double maxMilliseconds_;
	double startedAt_ = 0.0;
	std::uint32_t items_ = 0;
	std::size_t bytes_ = 0;
};

class PreviewRequestToken {
public:
	explicit PreviewRequestToken(std::uint32_t serial) : serial_(serial) {}
	bool isCurrent(std::uint32_t serial) const { return serial_ == serial; }
	std::uint32_t serial() const { return serial_; }

private:
	std::uint32_t serial_;
};

} // namespace openlr2_web
