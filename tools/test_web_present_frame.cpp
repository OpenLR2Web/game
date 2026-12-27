#include "../web/platform/src/web_present_frame.h"
#include "../web/platform/src/web_preview_schedule.h"

#include <cassert>
#include <string>
#include <vector>

struct FakeWebGL {
	std::string backbuffer = "uninitialized";
	std::string retainedTexture;
	std::string canvas;
	std::vector<std::string> commands;
	bool createSucceeds = true;
	bool copySucceeds = true;

	bool createTexture(int width, int height) {
		commands.push_back("allocate:" + std::to_string(width) + "x" + std::to_string(height));
		retainedTexture.clear();
		return createSucceeds && width > 0 && height > 0;
	}

	bool copyBackbuffer(int, int) {
		commands.push_back("copy-complete-backbuffer");
		if (!copySucceeds) return false;
		retainedTexture = backbuffer;
		return true;
	}

	void drawRetainedFrame(int width, int height) {
		commands.push_back("draw-retained:" + std::to_string(width) + "x" + std::to_string(height));
		canvas = retainedTexture;
	}
};

int main() {
	// Preview scheduling yields on either elapsed time, bytes, or item count,
	// whichever bound is reached first. Cancellation uses the same request-token
	// class that native preview parse/resource paths consult after each yield.
	openlr2_web::PreviewWorkBudget budget(4, 128, 4.0);
	budget.begin(100.0);
	assert(!budget.afterItem(24, 101.0));
	assert(!budget.afterItem(24, 102.0));
	assert(budget.afterItem(24, 104.0));
	assert(budget.items() == 3);
	assert(budget.bytes() == 72);
	budget.begin(200.0);
	assert(!budget.afterItem(64, 200.1));
	assert(budget.afterItem(64, 200.2));
	budget.begin(300.0);
	assert(!budget.afterItem(1, 300.1));
	assert(!budget.afterItem(1, 300.2));
	assert(!budget.afterItem(1, 300.3));
	assert(budget.afterItem(1, 300.4));
	const openlr2_web::PreviewRequestToken currentRequest(7);
	assert(currentRequest.isCurrent(7));
	assert(!currentRequest.isCurrent(8)); // later selection cancels this request

	openlr2_web::PresentedFrameState state;
	FakeWebGL gl;

	// No complete ScreenFlip has been captured: preview yield must not clear or
	// draw the mutable backbuffer onto the browser canvas.
	gl.canvas = "last browser-presented frame";
	gl.createSucceeds = false;
	gl.backbuffer = "complete first frame";
	assert(!state.capture(640, 480,
		[&](int w, int h) { return gl.createTexture(w, h); },
		[&](int w, int h) { return gl.copyBackbuffer(w, h); }));
	assert(!state.presentCached([&](int w, int h) { gl.drawRetainedFrame(w, h); }));
	assert(gl.canvas == "last browser-presented frame");
	assert(gl.commands.size() == 1);

	// ScreenFlip captures one complete frame. Later partial/black backbuffer
	// work cannot replace what a preview yield presents.
	gl.createSucceeds = true;
	gl.backbuffer = "complete song-select frame";
	assert(state.capture(640, 480,
		[&](int w, int h) { return gl.createTexture(w, h); },
		[&](int w, int h) { return gl.copyBackbuffer(w, h); }));
	gl.backbuffer = "partial frame after clear";
	assert(state.presentCached([&](int w, int h) { gl.drawRetainedFrame(w, h); }));
	assert(gl.canvas == "complete song-select frame");
	assert(gl.commands.back() == "draw-retained:640x480");

	// A failed copy at the same size keeps the previous good snapshot valid.
	gl.copySucceeds = false;
	gl.backbuffer = "black partial frame";
	assert(!state.capture(640, 480,
		[&](int w, int h) { return gl.createTexture(w, h); },
		[&](int w, int h) { return gl.copyBackbuffer(w, h); }));
	assert(state.presentCached([&](int w, int h) { gl.drawRetainedFrame(w, h); }));
	assert(gl.canvas == "complete song-select frame");

	// A resize invalidates the old texture. No stale-size frame is drawn until a
	// new complete capture succeeds.
	assert(!state.capture(800, 600,
		[&](int w, int h) { return gl.createTexture(w, h); },
		[&](int w, int h) { return gl.copyBackbuffer(w, h); }));
	assert(!state.valid());
	const std::string beforeInvalidYield = gl.canvas;
	assert(!state.presentCached([&](int w, int h) { gl.drawRetainedFrame(w, h); }));
	assert(gl.canvas == beforeInvalidYield);

	gl.copySucceeds = true;
	gl.backbuffer = "complete resized frame";
	assert(state.capture(800, 600,
		[&](int w, int h) { return gl.createTexture(w, h); },
		[&](int w, int h) { return gl.copyBackbuffer(w, h); }));
	assert(state.presentCached([&](int w, int h) { gl.drawRetainedFrame(w, h); }));
	assert(gl.canvas == "complete resized frame");
	return 0;
}
