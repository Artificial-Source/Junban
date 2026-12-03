// Run the signed-update trial on a visible desktop of its own, not behind
// first-login and other unrelated windows on the hosted ARM64 runner.
#include <windows.h>
#include <winsafer.h>
#include <stdio.h>
#include <wchar.h>

static BOOL named(HANDLE object, const wchar_t *expected) {
    wchar_t name[256];
    DWORD needed;
    return object && GetUserObjectInformationW(object, UOI_NAME, name, sizeof(name), &needed)
        && _wcsicmp(name, expected) == 0;
}

static BOOL input_is(const wchar_t *name) {
    HDESK active = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
    BOOL matches = named(active, name);
    if (active) CloseDesktop(active);
    return matches;
}

// NSIS restarts a normal user's app directly. An elevated installer instead
// needs Explorer to find the desktop user's token; this desktop has no shell.
static HANDLE normal_user(void) {
    SAFER_LEVEL_HANDLE level;
    HANDLE token = NULL;
    if (!SaferCreateLevel(SAFER_SCOPEID_USER, SAFER_LEVELID_NORMALUSER, SAFER_LEVEL_OPEN, &level, NULL))
        return NULL;
    BOOL created = SaferComputeTokenFromLevel(level, NULL, &token, 0, NULL);
    SaferCloseLevel(level);
    return created ? token : NULL;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR command, int show) {
    (void)instance; (void)previous; (void)show;
    wchar_t actions[5], runner[14];
    if (GetEnvironmentVariableW(L"GITHUB_ACTIONS", actions, 5) != 4 || wcscmp(actions, L"true")
        || GetEnvironmentVariableW(L"RUNNER_ENVIRONMENT", runner, 14) != 13 || wcscmp(runner, L"github-hosted")
        || !named(GetProcessWindowStation(), L"WinSta0") || !*command) {
        fprintf(stderr, "The input desktop trial requires an interactive GitHub-hosted runner.\n");
        return 1;
    }

    DWORD status = 1;
    HDESK original = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS | DESKTOP_SWITCHDESKTOP);
    if (!named(original, L"Default")) {
        fprintf(stderr, "Refusing to switch away from a locked or non-default desktop.\n");
        if (original) CloseDesktop(original);
        return 1;
    }
    wchar_t name[80];
    swprintf(name, 80, L"Junban-%lu-%llu", GetCurrentProcessId(), GetTickCount64());
    HDESK desktop = CreateDesktopW(name, NULL, NULL, 0, DESKTOP_CREATEWINDOW | DESKTOP_SWITCHDESKTOP, NULL);
    if (desktop && input_is(L"Default") && SwitchDesktop(desktop)) {
        STARTUPINFOW start = {0};
        PROCESS_INFORMATION child;
        start.cb = sizeof(start);
        start.lpDesktop = name;
        start.dwFlags = STARTF_USESTDHANDLES;
        start.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
        start.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
        start.hStdError = GetStdHandle(STD_ERROR_HANDLE);
        HANDLE user = normal_user();
        if (input_is(name) && user && CreateProcessAsUserW(user, NULL, command, NULL, NULL, TRUE,
                                                          CREATE_NO_WINDOW, NULL, NULL, &start, &child)) {
            CloseHandle(child.hThread);
            if (WaitForSingleObject(child.hProcess, INFINITE) != WAIT_OBJECT_0 ||
                !GetExitCodeProcess(child.hProcess, &status)) status = 1;
            CloseHandle(child.hProcess);
        } else {
            fprintf(stderr, "Could not start the trial on its input desktop (error %lu).\n", GetLastError());
        }
        if (user) CloseHandle(user);
        // Never change a desktop the OS has since locked or somebody else selected.
        if (!input_is(name) || !SwitchDesktop(original) || !input_is(L"Default")) {
            fprintf(stderr, "Could not safely restore the original input desktop.\n");
            status = 1;
        }
    } else {
        fprintf(stderr, "Could not activate the trial desktop (error %lu).\n", GetLastError());
    }
    if (desktop) CloseDesktop(desktop);
    CloseDesktop(original);
    return (int)status;
}
