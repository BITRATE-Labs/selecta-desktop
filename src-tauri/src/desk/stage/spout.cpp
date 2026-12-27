// The Spout sender behind spout.rs. Spout is BSD 2-Clause, see vendor/.
#include "SpoutDX.h"

namespace {
struct Sender : spoutDX {
    // As SendTexture, but it says when the picture was not handed over, and it
    // frees the lock of a receiver that died while reading.
    bool send(ID3D11Texture2D* picture) {
        D3D11_TEXTURE2D_DESC d;
        picture->GetDesc(&d);
        if (!CheckSender(d.Width, d.Height, d.Format)) return false;
        const bool ours = frame.CheckTextureAccess(m_pSharedTexture);
        if (ours) {
            m_pImmediateContext->CopyResource(m_pSharedTexture, picture);
            m_pImmediateContext->Flush();
            frame.SetNewFrame();
        }
        frame.AllowTextureAccess(m_pSharedTexture);
        return ours;
    }
    ~Sender() { ReleaseSender(); }
};
} // namespace

extern "C" {
void* selecta_spout_open(ID3D11Device* device, const char* name) {
    auto s = new Sender;
    // After a crash Spout still lists the old name while a receiver has it
    // open, and a new sender would become "name_1", which no receiver looks for.
    // The caller has made sure that no other Selecta sends.
    s->sendernames.ReleaseSenderName(name);
    if (s->OpenDirectX11(device) && s->SetSenderName(name)) return s;
    delete s;
    return nullptr;
}
bool selecta_spout_send(void* s, ID3D11Texture2D* picture) { return static_cast<Sender*>(s)->send(picture); }
void selecta_spout_close(void* s) { delete static_cast<Sender*>(s); }
}
