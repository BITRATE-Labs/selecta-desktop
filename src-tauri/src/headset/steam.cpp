// Narrow ABI adapter for Valve's C++ interfaces and D3D11. No DJ logic,
// window capture, controller binding, manifest, or Steam settings here.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <dxgi.h>
#include <wrl/client.h>
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <memory>
#include <new>
#include "openvr.h"

using Microsoft::WRL::ComPtr;
namespace {
struct Panel {
    HMODULE module{};
    decltype(&vr::VR_InitInternal2) init{};
    decltype(&vr::VR_GetGenericInterface) get{};
    decltype(&vr::VR_ShutdownInternal) shutdown{};
    vr::IVRSystem* system{};
    vr::IVROverlay* overlays{};
    vr::VROverlayHandle_t handle{vr::k_ulOverlayHandleInvalid};
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11Texture2D> texture;
    UINT width{}, height{};
    bool started{}, visible{};

    ~Panel() {
        if (overlays && handle != vr::k_ulOverlayHandleInvalid) {
            overlays->HideOverlay(handle);
            overlays->ClearOverlayTexture(handle);
            overlays->DestroyOverlay(handle);
        }
        if (started) shutdown();
        if (module) FreeLibrary(module);
    }

    bool load(const wchar_t* path) {
        module = LoadLibraryExW(path, nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (!module) return false;
        init = reinterpret_cast<decltype(init)>(GetProcAddress(module, "VR_InitInternal2"));
        get = reinterpret_cast<decltype(get)>(GetProcAddress(module, "VR_GetGenericInterface"));
        shutdown = reinterpret_cast<decltype(shutdown)>(GetProcAddress(module, "VR_ShutdownInternal"));
        return init && get && shutdown;
    }

    bool target(UINT w, UINT h, bool software) {
        width = w; height = h;
        ComPtr<IDXGIAdapter> adapter;
        if (!software) {
            int32_t index = -1;
            system->GetDXGIOutputInfo(&index);
            ComPtr<IDXGIFactory> factory;
            if (index < 0 || FAILED(CreateDXGIFactory(IID_PPV_ARGS(&factory))) ||
                FAILED(factory->EnumAdapters(static_cast<UINT>(index), &adapter))) return false;
        }
        const auto kind = software ? D3D_DRIVER_TYPE_WARP : D3D_DRIVER_TYPE_UNKNOWN;
        if (FAILED(D3D11CreateDevice(adapter.Get(), kind, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION,
                                     &device, nullptr, &context))) return false;
        D3D11_TEXTURE2D_DESC desc{};
        desc.Width = w;
        desc.Height = h;
        desc.MipLevels = desc.ArraySize = desc.SampleDesc.Count = 1;
        desc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        desc.Usage = D3D11_USAGE_DEFAULT;
        desc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
        return SUCCEEDED(device->CreateTexture2D(&desc, nullptr, &texture));
    }

    void upload(const uint8_t* bytes) {
        context->UpdateSubresource(texture.Get(), 0, nullptr, bytes, width * 4, 0);
        context->Flush();
    }
};
int overlay_error(vr::EVROverlayError error) {
    return error == vr::VROverlayError_None ? 0 : 2000 + static_cast<int>(error);
}
}

// Only the explicit user action calls this entry point. SteamVR chooses the
// current tracking universe and DXGI adapter. We never start a scene.
extern "C" int sr_vr_open(const wchar_t* path, UINT w, UINT h, Panel** out) {
    std::unique_ptr<Panel> p(new (std::nothrow) Panel);
    if (!p || !p->load(path)) return 1;
    vr::EVRInitError error = vr::VRInitError_None;
    p->init(&error, vr::VRApplication_Overlay, nullptr);
    if (error != vr::VRInitError_None) return 1000 + static_cast<int>(error);
    p->started = true;
    p->system = static_cast<vr::IVRSystem*>(p->get(vr::IVRSystem_Version, &error));
    if (!p->system || error != vr::VRInitError_None) return 2;
    error = p->system->SetSDKVersion(vr::k_nSteamVRVersionMajor, vr::k_nSteamVRVersionMinor, vr::k_nSteamVRVersionBuild);
    if (error != vr::VRInitError_None) return 2;
    p->overlays = static_cast<vr::IVROverlay*>(p->get(vr::IVROverlay_Version, &error));
    if (!p->overlays || error != vr::VRInitError_None) return 2;
    if (!p->target(w, h, false)) return 3;
    int result = overlay_error(p->overlays->CreateOverlay("net.basicbit.selecta.monitor", "Selecta", &p->handle));
    if (!result) result = overlay_error(p->overlays->SetOverlayInputMethod(p->handle, vr::VROverlayInputMethod_None));
    if (result) return result;
    *out = p.release();
    return 0;
}
extern "C" int sr_vr_pose(Panel* p, float* matrix) {
    vr::TrackedDevicePose_t pose{};
    p->system->GetDeviceToAbsoluteTrackingPose(vr::TrackingUniverseStanding, 0, &pose, 1);
    if (!pose.bPoseIsValid || !pose.bDeviceIsConnected) return 4;
    std::memcpy(matrix, pose.mDeviceToAbsoluteTracking.m, 12 * sizeof(float));
    return 0;
}
extern "C" int sr_vr_place(Panel* p, const float* matrix, float width) {
    vr::HmdMatrix34_t transform{};
    std::memcpy(transform.m, matrix, 12 * sizeof(float));
    int result = overlay_error(p->overlays->SetOverlayWidthInMeters(p->handle, width));
    if (result) return result;
    return overlay_error(p->overlays->SetOverlayTransformAbsolute(p->handle,
        vr::TrackingUniverseStanding, &transform));
}
extern "C" int sr_vr_frame(Panel* p, const uint8_t* pixels) {
    vr::VREvent_t event{};
    while (p->system->PollNextEvent(&event, sizeof(event))) {
        if (event.eventType == vr::VREvent_Quit) {
            p->system->AcknowledgeQuit_Exiting();
            return 5;
        }
    }
    p->upload(pixels);
    if (FAILED(p->device->GetDeviceRemovedReason())) return 3;
    vr::Texture_t image{p->texture.Get(), vr::TextureType_DirectX, vr::ColorSpace_Gamma};
    int result = overlay_error(p->overlays->SetOverlayTexture(p->handle, &image));
    if (!result && !p->visible) {
        result = overlay_error(p->overlays->ShowOverlay(p->handle));
        p->visible = !result;
    }
    return result;
}
extern "C" void sr_vr_close(Panel* panel) { delete panel; }

// Isolated check. Resolve the packaged ABI and compare every byte of an
// uploaded frame with a staging readback on Microsoft's software adapter.
// Never initialize OpenVR, enumerate a headset or enter a user's session.
extern "C" int sr_vr_check(const wchar_t* path, UINT w, UINT h, const uint8_t* pixels) {
    Panel p;
    if (!p.load(path)) return 1;
    if (!p.target(w, h, true)) return 3;
    p.upload(pixels);
    D3D11_TEXTURE2D_DESC desc{};
    p.texture->GetDesc(&desc);
    desc.BindFlags = 0;
    desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    desc.Usage = D3D11_USAGE_STAGING;
    ComPtr<ID3D11Texture2D> copy;
    if (FAILED(p.device->CreateTexture2D(&desc, nullptr, &copy))) return 6;
    p.context->CopyResource(copy.Get(), p.texture.Get());
    D3D11_MAPPED_SUBRESOURCE map{};
    if (FAILED(p.context->Map(copy.Get(), 0, D3D11_MAP_READ, 0, &map))) return 6;
    bool equal = true;
    for (UINT y=0; y<h; y++) {
        const uint8_t* row = static_cast<uint8_t*>(map.pData) + y * map.RowPitch;
        if (std::memcmp(row, pixels + y*w*4, w*4) != 0) { equal = false; break; }
    }
    p.context->Unmap(copy.Get(), 0);
    return equal ? 0 : 6;
}
