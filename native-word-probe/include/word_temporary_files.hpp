#pragma once

#import <Foundation/Foundation.h>
#include <cerrno>
#include <ctime>
#include <dirent.h>
#include <fcntl.h>
#include <os/log.h>
#include <string_view>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

namespace bridge_probe::word_temporary_files {

inline constexpr std::time_t RetentionSeconds=24*60*60;
inline constexpr unsigned MaximumEntries=4096;

inline int openDirectory(NSURL* directory){
    if(!directory.isFileURL||![directory.lastPathComponent isEqualToString:@".EquationLab"]){errno=EINVAL;return -1;}
    const int fd=open(directory.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    if(fd<0)return -1;
    struct stat st{};
    if(!fstat(fd,&st)&&st.st_uid==geteuid()&&!(st.st_mode&0022))return fd;
    close(fd);errno=EPERM;return -1;
}

inline bool isFragment(std::string_view name){
    constexpr std::string_view prefix="word-insert-",suffix=".docx";
    if(name.size()!=prefix.size()+32+suffix.size()||!name.starts_with(prefix)||!name.ends_with(suffix))return false;
    for(const char c:name.substr(prefix.size(),32))if(!(c>='0'&&c<='9')&&!(c>='a'&&c<='f'))return false;
    return true;
}

inline bool ownedRegular(const struct stat& st){
    return S_ISREG(st.st_mode)&&st.st_uid==geteuid()&&st.st_nlink==1;
}

inline bool sameFile(const struct stat& file,const struct stat& expected){
    return ownedRegular(file)&&file.st_dev==expected.st_dev&&file.st_ino==expected.st_ino&&file.st_size==expected.st_size
        &&file.st_ctimespec.tv_sec==expected.st_ctimespec.tv_sec&&file.st_ctimespec.tv_nsec==expected.st_ctimespec.tv_nsec
        &&file.st_mtimespec.tv_sec==expected.st_mtimespec.tv_sec&&file.st_mtimespec.tv_nsec==expected.st_mtimespec.tv_nsec;
}

// Remove only a uniquely named fragment from the checked directory.
inline void remove(int directory,const char* name,const struct stat& expected){
    if(!isFragment(name))return;
    struct stat current{};
    if(fstatat(directory,name,&current,AT_SYMLINK_NOFOLLOW)||!sameFile(current,expected))return;
    if(unlinkat(directory,name,0)&&errno!=ENOENT)os_log_error(OS_LOG_DEFAULT,"WordHostTemporaryFiles unlink code=%d",errno);
}

inline void sweepFile(int directory,const char* name,std::time_t oldest){
    struct stat candidate{};
    if(fstatat(directory,name,&candidate,AT_SYMLINK_NOFOLLOW)||!ownedRegular(candidate)||candidate.st_mtime>oldest)return;
    const int file=openat(directory,name,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(file<0)return;
    // A claimed fragment holds a shared lock until Word is done with it.
    struct stat opened{};
    if(!flock(file,LOCK_EX|LOCK_NB)&&!fstat(file,&opened)&&sameFile(opened,candidate))remove(directory,name,opened);
    close(file);
}

inline void sweep(NSURL* directory,std::time_t now=std::time(nullptr)){
    if(now<=RetentionSeconds)return;
    const int fd=openDirectory(directory);
    if(fd<0)return;
    DIR* entries=fdopendir(fd);
    if(!entries){close(fd);return;}
    const std::time_t oldest=now-RetentionSeconds;
    // Match the actual directory entry spelling, even on case-insensitive volumes.
    for(unsigned visited=0;visited<MaximumEntries;++visited){
        const dirent* entry=readdir(entries);
        if(!entry)break;
        if(isFragment(entry->d_name))sweepFile(fd,entry->d_name,oldest);
    }
    closedir(entries);
}

}
