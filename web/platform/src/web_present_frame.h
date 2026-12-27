#pragma once

namespace openlr2_web {

// Tracks only frames copied after a completed native ScreenFlip. The browser
// preview yield path may replay this snapshot, but must never fall back to the
// mutable backbuffer while no complete snapshot is available.
class PresentedFrameState {
public:
	template <typename CreateTexture, typename CopyBackbuffer>
	bool capture(int width, int height, CreateTexture&& createTexture, CopyBackbuffer&& copyBackbuffer) {
		if (width <= 0 || height <= 0) return false;
		if (width != width_ || height != height_) {
			width_ = width;
			height_ = height;
			valid_ = false;
			allocated_ = false;
		}
		if (!allocated_) allocated_ = createTexture(width_, height_);
		if (!allocated_) return false;
		if (!copyBackbuffer(width_, height_)) return false;
		valid_ = true;
		return true;
	}

	void invalidate() {
		width_ = 0;
		height_ = 0;
		valid_ = false;
		allocated_ = false;
	}

	template <typename DrawCachedFrame>
	bool presentCached(DrawCachedFrame&& drawCachedFrame) const {
		if (!valid_) return false;
		drawCachedFrame(width_, height_);
		return true;
	}

	bool valid() const { return valid_; }
	int width() const { return width_; }
	int height() const { return height_; }

private:
	int width_ = 0;
	int height_ = 0;
	bool valid_ = false;
	bool allocated_ = false;
};

} // namespace openlr2_web
