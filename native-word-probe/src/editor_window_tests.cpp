#include "equation_object.cpp"
#include <iostream>
#include <stdexcept>
using namespace bridge_probe;
namespace {
void check(bool ok,const char* message){if(!ok)throw std::runtime_error(message);}
struct Site final:OleClientSite {
    OleObject* activateOnClose=nullptr;
    ULong refs=1;std::vector<std::int32_t> visibility;int saves=0;HResult saveResult=Ok;
    HResult QueryInterface(const Guid&,void** out)override{if(!out)return PointerError;*out=this;AddRef();return Ok;}
    ULong AddRef()override{return ++refs;}ULong Release()override{return --refs;}
    HResult SaveObject()override{++saves;return saveResult;}
    HResult GetMoniker(std::uint32_t,std::uint32_t,Unknown** out)override{if(out)*out=nullptr;return NotImplemented;}
    HResult GetContainer(Unknown** out)override{if(out)*out=nullptr;return NotImplemented;}
    HResult ShowObject()override{throw std::runtime_error("editor must not reveal its Word container");}
    HResult OnShowWindow(std::int32_t value)override{
        visibility.push_back(value);
        if(!value&&activateOnClose)check(activateOnClose->DoVerb(0,nullptr,nullptr,0,nullptr,nullptr)==Ok,"nested activation");
        return Ok;
    }
    HResult RequestNewObjectLayout()override{return Ok;}
};
std::uint64_t session=0;
std::vector<std::uint8_t> lastOpenedNative;
HResult normalOpen(std::uint64_t id,const std::uint8_t* data,std::size_t size,void*){session=id;lastOpenedNative.assign(data,data+size);return Ok;}
HResult failedOpen(std::uint64_t,const std::uint8_t*,std::size_t,void*){return Unexpected;}
HResult backgroundApply(std::uint64_t id,const std::uint8_t*,std::size_t,void*){return completeEdit(id,nullptr,0,false);}

struct MockSink final:AdviseSink {
    ULong refs=1;int data=0,view=0,save=0,close=0;
    HResult QueryInterface(const Guid&,void** out)override{if(!out)return PointerError;*out=this;AddRef();return Ok;}
    ULong AddRef()override{return ++refs;}ULong Release()override{return --refs;}
    void OnDataChange(FormatEtc*,StgMedium*)override{++data;}
    void OnViewChange(std::uint32_t,std::int32_t)override{++view;}
    void OnRename(Unknown*)override{}
    void OnSave()override{++save;}
    void OnClose()override{++close;}
};

struct MockStream final:Stream {
    ULong refs=1;
    std::vector<std::uint8_t>* target=nullptr;
    std::size_t readPos=0;
    int* remainingShortWrites=nullptr;
    bool alwaysShortWrite=false;
    HResult QueryInterface(const Guid&,void** out)override{if(!out)return PointerError;*out=this;AddRef();return Ok;}
    ULong AddRef()override{return ++refs;}ULong Release()override{auto n=--refs;if(!n)delete this;return n;}
    HResult Read(void* out,ULong count,ULong* read)override{
        const auto avail=target&&readPos<target->size()?std::min<std::size_t>(count,target->size()-readPos):0;
        if(avail)std::memcpy(out,target->data()+readPos,avail);
        readPos+=avail;if(read)*read=static_cast<ULong>(avail);return Ok;
    }
    HResult Write(const void* data,ULong count,ULong* written)override{
        const bool shortWrite=alwaysShortWrite||(remainingShortWrites&&*remainingShortWrites>0);
        if(remainingShortWrites&&*remainingShortWrites>0)--(*remainingShortWrites);
        const auto* bytes=static_cast<const std::uint8_t*>(data);
        if(shortWrite){
            const ULong partial=count>4?4:0;
            if(target)target->assign(bytes,bytes+partial);
            if(written)*written=partial;
            return Ok;
        }
        if(target)target->assign(bytes,bytes+count);
        if(written)*written=count;
        return Ok;
    }
    HResult Seek(LargeInteger,std::uint32_t,ULargeInteger*)override{return NotImplemented;}
    HResult SetSize(ULargeInteger)override{return NotImplemented;}
    HResult CopyTo(Stream*,ULargeInteger,ULargeInteger*,ULargeInteger*)override{return NotImplemented;}
    HResult Commit(std::uint32_t)override{return Ok;}
    HResult Revert()override{return Ok;}
    HResult LockRegion(ULargeInteger,ULargeInteger,std::uint32_t)override{return NotImplemented;}
    HResult UnlockRegion(ULargeInteger,ULargeInteger,std::uint32_t)override{return NotImplemented;}
    HResult Stat(StatStg* st,std::uint32_t)override{
        if(!st)return PointerError;*st={};
        st->size.value=target?static_cast<std::uint64_t>(target->size()):0;
        return Ok;
    }
    HResult Clone(Stream**)override{return NotImplemented;}
};

struct MockStorage final:Storage {
    ULong refs=1;
    std::vector<std::uint8_t> nativeStream;
    Guid clsid=ProbeClassId;
    int remainingShortWrites=0;
    bool alwaysShortWrite=false;
    HResult QueryInterface(const Guid&,void** out)override{if(!out)return PointerError;*out=this;AddRef();return Ok;}
    ULong AddRef()override{return ++refs;}ULong Release()override{return --refs;}
    HResult CreateStream(const OleChar*,std::uint32_t,std::uint32_t,std::uint32_t,Stream** out)override{
        if(!out)return PointerError;
        auto* s=new MockStream();s->target=&nativeStream;s->remainingShortWrites=&remainingShortWrites;s->alwaysShortWrite=alwaysShortWrite;
        *out=s;return Ok;
    }
    HResult OpenStream(const OleChar*,void*,std::uint32_t,std::uint32_t,Stream** out)override{
        if(!out)return PointerError;
        auto* s=new MockStream();s->target=&nativeStream;
        *out=s;return Ok;
    }
    HResult CreateStorage(const OleChar*,std::uint32_t,std::uint32_t,std::uint32_t,Storage**)override{return NotImplemented;}
    HResult OpenStorage(const OleChar*,Storage*,std::uint32_t,OleChar**,std::uint32_t,Storage**)override{return NotImplemented;}
    HResult CopyTo(std::uint32_t,const Guid*,OleChar**,Storage*)override{return Ok;}
    HResult MoveElementTo(const OleChar*,Storage*,const OleChar*,std::uint32_t)override{return NotImplemented;}
    HResult Commit(std::uint32_t)override{return Ok;}
    HResult Revert()override{return Ok;}
    HResult EnumElements(std::uint32_t,void*,std::uint32_t,EnumStatStg**)override{return NotImplemented;}
    HResult DestroyElement(const OleChar*)override{return NotImplemented;}
    HResult RenameElement(const OleChar*,const OleChar*)override{return NotImplemented;}
    HResult SetElementTimes(const OleChar*,const FileTime*,const FileTime*,const FileTime*)override{return NotImplemented;}
    HResult SetClass(const Guid& id)override{clsid=id;return Ok;}
    HResult SetStateBits(std::uint32_t,std::uint32_t)override{return Ok;}
    HResult Stat(StatStg* st,std::uint32_t)override{if(!st)return PointerError;*st={};st->clsid=clsid;return Ok;}
};

struct SavingSite final:OleClientSite {
    ULong refs=1;int saves=0;HResult saveResult=Ok;
    PersistStorage* persist=nullptr;Storage* saveTarget=nullptr;bool callPersist=false;bool handsOffOnFailure=false;
    HResult QueryInterface(const Guid&,void** out)override{if(!out)return PointerError;*out=this;AddRef();return Ok;}
    ULong AddRef()override{return ++refs;}ULong Release()override{return --refs;}
    HResult SaveObject()override{
        ++saves;
        if(callPersist&&persist&&saveTarget){
            auto hr=persist->Save(saveTarget,1);
            if(hr<0){
                if(handsOffOnFailure)persist->HandsOffStorage();
                return hr;
            }
            if(saveResult<0){
                if(handsOffOnFailure)persist->HandsOffStorage();
                return saveResult;
            }
            return persist->SaveCompleted(nullptr);
        }
        return saveResult;
    }
    HResult GetMoniker(std::uint32_t,std::uint32_t,Unknown** out)override{if(out)*out=nullptr;return NotImplemented;}
    HResult GetContainer(Unknown** out)override{if(out)*out=nullptr;return NotImplemented;}
    HResult ShowObject()override{return Ok;}
    HResult OnShowWindow(std::int32_t)override{return Ok;}
    HResult RequestNewObjectLayout()override{return Ok;}
};

std::vector<std::uint8_t> makeNative(std::uint8_t tag){
    std::vector<std::uint8_t> n(29,0);n[0]=28;n[8]=1;n[28]=tag;return n;
}
}
int main(){try{
    Site first,second;auto* object=new EquationObject(ProbeClassId);setEditorHooks(normalOpen,nullptr);
    check(object->DoVerb(0,nullptr,&first,0,nullptr,nullptr)==Ok,"first open failed");const auto initial=session;
    check(first.visibility==std::vector<std::int32_t>{1},"Word never learned that the editor opened");
    check(object->DoVerb(0,nullptr,&first,0,nullptr,nullptr)==Ok&&session==initial,"repeat activation replaced the session");
    check(first.visibility.size()==1,"repeat activation re-shaded the Word object");
    const std::uint8_t invalid[1]={0};check(completeEdit(session,invalid,1,true)==StorageHeaderError,"invalid save accepted");
    check(first.visibility.size()==1,"failed save cleared Word's open-object state");
    check(completeEdit(session,nullptr,0,false)==Ok&&first.visibility==std::vector<std::int32_t>({1,0}),"cancel did not balance open/close");
    check(object->DoVerb(0,nullptr,&first,0,nullptr,nullptr)==Ok,"save failure setup");
    std::vector<std::uint8_t> native(29);native[0]=28;native[8]=1;first.saveResult=Unexpected;
    check(completeEdit(session,native.data(),native.size(),true)==Unexpected&&first.visibility.back()==1,"container save failure cleared the open window");
    first.saveResult=Ok;
    check(completeEdit(session,native.data(),native.size(),true)==Ok&&first.visibility.back()==0&&first.saves==2,"successful retry did not close the external window");
    check(object->DoVerb(0,nullptr,&first,0,nullptr,nullptr)==Ok,"second open failed");
    check(object->SetClientSite(&second)==Ok&&first.visibility.back()==0,"replaced client site kept stale open shading");
    check(object->DoVerb(0,nullptr,&second,0,nullptr,nullptr)==Ok&&second.visibility==std::vector<std::int32_t>{1},"new site did not receive open state");
    check(object->Close(1)==Ok&&second.visibility==std::vector<std::int32_t>({1,0}),"container close did not balance external window");object->Release();
    Site background;object=new EquationObject(ProbeClassId);setEditorHooks(backgroundApply,nullptr);
    check(object->DoVerb(0,nullptr,&background,0,nullptr,nullptr)==Ok&&background.visibility.empty(),"synchronous background save reported a visible editor");object->Close(1);object->Release();
    Site failed;object=new EquationObject(ProbeClassId);setEditorHooks(failedOpen,nullptr);
    check(object->DoVerb(0,nullptr,&failed,0,nullptr,nullptr)==Unexpected&&failed.visibility.empty(),"failed launch left Word shaded");object->Close(1);object->Release();
    for(bool save:{false,true}){
        setEditorHooks(normalOpen,nullptr);
        Site owner;auto* a=new EquationObject(ProbeClassId);auto* b=new EquationObject(ProbeClassId);
        owner.activateOnClose=b;
        check(a->DoVerb(0,nullptr,&owner,0,nullptr,nullptr)==Ok,"nested activation setup");
        const auto data=makeNative(7);
        if(save)check(commitEdit(session,data.data(),data.size(),data.data(),data.size(),{1,1},true).commitResult==Ok,"nested save");
        else check(completeEdit(session,nullptr,0,false,true)==Ok,"nested cancel");
        check(editObjectIdentity(session)==b->identity()&&owner.visibility==std::vector<std::int32_t>({1,0}),"late reopen overrode OnShowWindow activation");
        a->Close(1);a->Release();b->Close(1);b->Release();
    }

    // P0-5a: Short-write failure without host notifications rolls back native, preview, extent, and dirty, then closes cleanly.
    {
        setEditorHooks(normalOpen,nullptr);
        MockStorage src,separateTarget;
        const auto oldNative=makeNative(0x11),newNative=makeNative(0x22);
        const std::vector<std::uint8_t> oldPdf{'%','P','D','F','-','1','.','4','A'},newPdf{'%','P','D','F','-','1','.','4','B'};
        src.nativeStream=oldNative;
        separateTarget.alwaysShortWrite=true;
        auto* obj=new EquationObject(ProbeClassId);
        check(obj->Load(&src)==Ok&&obj->IsDirty()==1,"short-write setup load");
        SavingSite site;site.persist=obj;site.saveTarget=&separateTarget;site.callPersist=true;
        check(obj->DoVerb(0,nullptr,&site,0,nullptr,nullptr)==Ok,"short-write initial open");
        const auto sid0=session;
        site.callPersist=false;site.saveResult=Ok;
        check(commitEdit(sid0,oldNative.data(),oldNative.size(),oldPdf.data(),oldPdf.size(),{2000,1000}).commitResult==Ok,"seed initial preview/extent");
        check(obj->SaveCompleted(nullptr)==Ok&&obj->IsDirty()==1,"seed clean state");
        site.callPersist=true;site.saves=0;
        check(obj->DoVerb(0,nullptr,&site,0,nullptr,nullptr)==Ok,"open before short-write");
        const auto sid1=session;
        auto res=commitEdit(sid1,newNative.data(),newNative.size(),newPdf.data(),newPdf.size(),{4000,2000});
        check(res.commitResult==Unexpected&&res.rolledBack&&!res.hostNotified&&!res.uncertain,"short-write on separate target must roll back cleanly without uncertainty");
        check(obj->IsDirty()==1,"short-write rollback must restore clean dirty state");
        SizeL ext{};check(obj->GetExtent(1,&ext)==Ok&&ext.width==2000&&ext.height==1000,"short-write rollback must restore previous extent");
        check(completeEdit(sid1,nullptr,0,false)==Ok,"cancel after rolled-back short-write");
        check(obj->DoVerb(0,nullptr,&site,0,nullptr,nullptr)==Ok&&lastOpenedNative==oldNative,"reopen after short-write rollback must expose old native bytes");
        check(obj->Close(0)==Ok&&site.saves==1,"Close(0) after rolled-back failure must close cleanly without re-saving");
        obj->Release();
        check(site.refs==1,"short-write site ref balanced");
    }

    // P0-5b: In-place source short-write that cannot be restored still rolls back memory and reports uncertain.
    {
        setEditorHooks(normalOpen,nullptr);
        MockStorage src;
        const auto oldNative=makeNative(0x31),newNative=makeNative(0x32);
        const std::vector<std::uint8_t> newPdf{'%','P','D','F','-','1','.','4','C'};
        src.nativeStream=oldNative;
        auto* obj=new EquationObject(ProbeClassId);
        check(obj->Load(&src)==Ok,"unrestorable short-write load");
        src.alwaysShortWrite=true;
        SavingSite site;site.persist=obj;site.saveTarget=&src;site.callPersist=true;
        check(obj->DoVerb(0,nullptr,&site,0,nullptr,nullptr)==Ok,"unrestorable short-write open");
        const auto sid=session;
        auto res=commitEdit(sid,newNative.data(),newNative.size(),newPdf.data(),newPdf.size(),{3000,1500});
        check(res.commitResult==Unexpected&&!res.rolledBack&&res.uncertain,"unrestorable in-place short-write must report uncertain");
        check(obj->IsDirty()==1,"memory dirty state must still roll back on unrestorable short-write");
        check(completeEdit(sid,nullptr,0,false)==Ok,"cancel after unrestorable short-write");
        check(obj->Close(0)==Ok,"Close(0) after unrestorable short-write must succeed");
        obj->Release();
    }

    // P0-5c: SaveObject failure AFTER notifying view/data advise sink rolls back memory AND reports uncertain.
    {
        setEditorHooks(normalOpen,nullptr);
        MockStorage src;
        const auto oldNative=makeNative(0x41),newNative=makeNative(0x42);
        const std::vector<std::uint8_t> newPdf{'%','P','D','F','-','1','.','4','D'};
        src.nativeStream=oldNative;
        auto* obj=new EquationObject(ProbeClassId);
        check(obj->Load(&src)==Ok,"notified failure load");
        MockSink sink;
        check(obj->SetAdvise(1,0,&sink)==Ok,"attach view sink");
        SavingSite site;site.saveResult=Unexpected;
        check(obj->DoVerb(0,nullptr,&site,0,nullptr,nullptr)==Ok,"notified failure open");
        const auto sid=session;
        auto res=commitEdit(sid,newNative.data(),newNative.size(),newPdf.data(),newPdf.size(),{5000,2500});
        check(res.commitResult==Unexpected&&res.hostNotified&&res.uncertain&&sink.view==1,"SaveObject failure after host view notification must report uncertain");
        check(obj->IsDirty()==1,"notified failure must still roll back dirty state");
        SizeL ext{};check(obj->GetExtent(1,&ext)==Ok&&ext.width==2540&&ext.height==1270,"notified failure must roll back extent");
        check(completeEdit(sid,nullptr,0,false)==Ok,"cancel after notified failure");
        check(obj->DoVerb(0,nullptr,&site,0,nullptr,nullptr)==Ok&&lastOpenedNative==oldNative,"notified failure must roll back native bytes in memory");
        check(obj->Close(0)==Ok&&site.saves==1,"Close(0) after notified failure must succeed cleanly");
        obj->Release();
        check(sink.refs==1&&site.refs==1,"notified failure refs balanced");
    }

    // P1-3: Reopen DoVerb failure after committed save must NOT overwrite commitResult == Ok.
    {
        setEditorHooks(normalOpen,nullptr);
        MockStorage src;
        const auto oldNative=makeNative(0x51),newNative=makeNative(0x52);
        const std::vector<std::uint8_t> newPdf{'%','P','D','F','-','1','.','4','E'};
        src.nativeStream=oldNative;
        auto* obj=new EquationObject(ProbeClassId);
        check(obj->Load(&src)==Ok,"reopen failure test load");
        SavingSite site;site.persist=obj;site.saveTarget=&src;site.callPersist=true;
        check(obj->DoVerb(0,nullptr,&site,0,nullptr,nullptr)==Ok,"reopen failure test open");
        const auto sid=session;
        bool afterCommitRan=false;
        auto onCommit=[](void* ctx){
            *static_cast<bool*>(ctx)=true;
            setEditorHooks(failedOpen,nullptr);
        };
        auto res=commitEdit(sid,newNative.data(),newNative.size(),newPdf.data(),newPdf.size(),{2540,1270},true,onCommit,&afterCommitRan);
        check(afterCommitRan,"afterCommit callback must run before reopen DoVerb");
        check(res.commitResult==Ok&&res.reopenResult==Unexpected&&!res.uncertain,"reopen DoVerb failure must stay separate from committed save Ok");
        check(site.saves==1&&src.nativeStream==newNative&&obj->IsDirty()==1,"committed save must remain persisted despite reopen failure");
        check(obj->Close(1)==Ok,"close after reopen failure");
        obj->Release();
        check(site.refs==1,"reopen failure site ref balanced");
    }

    // Fix #6: Short-write touches source storage and host calls HandsOffStorage before failing SaveObject -> must report uncertain even with zero advise sinks.
    {
        setEditorHooks(normalOpen,nullptr);
        MockStorage src;
        const auto oldNative=makeNative(0x61),newNative=makeNative(0x62);
        src.nativeStream=oldNative;
        src.remainingShortWrites=1;
        auto* obj=new EquationObject(ProbeClassId);
        check(obj->Load(&src)==Ok,"handsOff uncertain test load");
        SavingSite site;site.persist=obj;site.saveTarget=&src;site.callPersist=true;site.handsOffOnFailure=true;
        check(obj->DoVerb(0,nullptr,&site,0,nullptr,nullptr)==Ok,"handsOff uncertain test open");
        const auto sid=session;
        auto res=commitEdit(sid,newNative.data(),newNative.size(),nullptr,0,{0,0});
        check(res.commitResult==Unexpected&&!res.hostNotified&&!res.rolledBack&&res.uncertain,
              "touched source storage + HandsOffStorage must report uncertain=true and rolledBack=false");
        check(obj->IsDirty()==1,"in-memory dirty flag still restored after hands-off failure");
        check(completeEdit(sid,nullptr,0,false)==Ok,"cancel session cleanly after hands-off failure");
        check(obj->Close(0)==Ok,"Close(0) after hands-off failure");
        obj->Release();
        check(site.refs==1,"hands-off uncertain site ref balanced");
    }

    check(first.refs==1&&second.refs==1&&background.refs==1&&failed.refs==1&&liveEquationObjects()==0,"window lifecycle leaked a client/owner");
    std::cout<<"{\"out_of_place_open_close_balanced\":true,\"repeat_open_not_reshaded\":true,\"failed_save_keeps_window\":true,\"background_save_no_window\":true,\"failed_launch_no_window\":true,\"p0_5_short_write_rollback\":true,\"p0_5_notified_save_failure_uncertain\":true,\"p0_5_close_after_failure\":true,\"p1_3_reopen_failure_preserves_commit_ok\":true,\"gui_used\":false}\n";
    return 0;
}catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}}
