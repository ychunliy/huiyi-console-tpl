# Jushuitan Open Platform: merchant self-developed app authorization (docs 23, 70).
param([switch]$SecretFromClipboard)

$ErrorActionPreference = 'Stop'

function Assert-JushuitanAppSecret {
    param([string]$AppSecret)

    if ($AppSecret.Length -le 1 -or $AppSecret -match '[*\u2022\u25cf\u2026\uFF0A]') {
        throw 'App Secret looks incomplete or masked. Copy the complete secret from the same app, not the stars shown on screen. No request was sent.'
    }
}

function Read-JushuitanClipboardSecret {
    try {
        $value = Get-Clipboard -Raw -ErrorAction Stop
    } catch {
        throw 'Could not read the Windows clipboard. No request was sent.'
    }
    if ($value -isnot [string]) {
        throw 'The clipboard does not contain text. No request was sent.'
    }
    $value = $value.Trim()
    if ($value -match '[\r\n]') {
        throw 'The clipboard contains multiple lines. Copy just the App Secret. No request was sent.'
    }
    Assert-JushuitanAppSecret -AppSecret $value
    return $value
}

function New-JushuitanInitTokenRequest {
    param(
        [string]$AppKey,
        [string]$AppSecret,
        [long]$Timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(),
        [string]$Code = [Guid]::NewGuid().ToString('N').Substring(0, 6)
    )

    return New-JushuitanSignedRequest -Path '/openWeb/auth/getInitToken' -AppSecret $AppSecret -Fields @{
        app_key = $AppKey
        timestamp = [string]$Timestamp
        grant_type = 'authorization_code'
        charset = 'utf-8'
        code = $Code
    }
}

function New-JushuitanSignedRequest {
    param(
        [ValidateSet('/openWeb/auth/getInitToken','/open/shops/query','/open/orders/single/query','/open/refund/single/query')]
        [string]$Path,
        [string]$AppSecret,
        [hashtable]$Fields
    )
    $fields = $Fields.Clone()
    $fields.Remove('sign')
    [string[]]$sortedKeys = $fields.Keys
    [Array]::Sort($sortedKeys, [StringComparer]::Ordinal)
    $pairs = foreach ($key in $sortedKeys) {
        $key + $fields[$key]
    }
    $md5 = [Security.Cryptography.MD5]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($AppSecret + ($pairs -join ''))
        try {
            $fields.sign = [BitConverter]::ToString($md5.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
        } finally {
            [Array]::Clear($bytes, 0, $bytes.Length)
        }
    } finally {
        $md5.Dispose()
    }
    # Encode the form explicitly so Windows PowerShell 5.1 and PowerShell 7
    # send the same field values used in the signature.
    $formPairs = foreach ($key in ($sortedKeys + 'sign')) {
        [Uri]::EscapeDataString($key) + '=' + [Uri]::EscapeDataString($fields[$key])
    }
    return @{
        Uri = 'https://openapi.jushuitan.com' + $Path
        Method = 'Post'
        ContentType = 'application/x-www-form-urlencoded;charset=utf-8'
        Body = ($formPairs -join '&')
        TimeoutSec = 30
        MaximumRedirection = 0
        UseBasicParsing = $true
        ErrorAction = 'Stop'
    }
}

function ConvertFrom-JushuitanTokenResponse {
    param($Response, [DateTimeOffset]$ReceivedAt = [DateTimeOffset]::UtcNow)

    $apiCode = [string]$Response.code
    if ($apiCode -cne '0') {
        if ($apiCode -match '^-?[0-9]{1,8}$') {
            throw "Jushuitan rejected the request (API code: $apiCode)."
        }
        throw 'Jushuitan returned an unexpected response.'
    }

    $data = $Response.data
    if ($data.access_token -isnot [string] -or [string]::IsNullOrWhiteSpace($data.access_token) -or
        $data.refresh_token -isnot [string] -or [string]::IsNullOrWhiteSpace($data.refresh_token) -or
        [string]$data.expires_in -notmatch '^[1-9][0-9]{0,8}$') {
        throw 'Jushuitan returned an incomplete token response.'
    }

    return [ordered]@{
        access_token = $data.access_token
        refresh_token = $data.refresh_token
        expires_at_utc = $ReceivedAt.AddSeconds([long]$data.expires_in).UtcDateTime.ToString('o')
    }
}

function Save-JushuitanToken {
    param($Token, [string]$Path)

    $json = $Token | ConvertTo-Json
    # CreateNew prevents overwriting an existing token, even if a second run started in parallel.
    $file = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $writer = [IO.StreamWriter]::new($file, [Text.UTF8Encoding]::new($false))
        try { $writer.WriteLine($json) } finally { $writer.Dispose() }
    } finally {
        $file.Dispose()
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    try {
        $folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'HuiyiERP'
        $tokenPath = Join-Path $folder 'jushuitan-token.local'
        if (Test-Path -LiteralPath $tokenPath) {
            throw "A token file already exists: $tokenPath. Move it to a private location before running again."
        }
        [void][IO.Directory]::CreateDirectory($folder)

        $appKey = (Read-Host 'App Key').Trim()
        if (-not $appKey) { throw 'App Key is required.' }
        $secureSecret = $null
        $secretPointer = [IntPtr]::Zero
        try {
            if ($SecretFromClipboard) {
                $ack = Read-Host 'Copy the App Secret in your browser now. Return here and press Enter WITHOUT pasting' -AsSecureString
                if ($null -ne $ack) { $ack.Dispose() }
                $secret = Read-JushuitanClipboardSecret
                Write-Host 'Secret read from clipboard (not displayed).'
            } else {
                $secureSecret = Read-Host 'App Secret (hidden)' -AsSecureString
                $secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureSecret)
                $secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer).Trim()
                Assert-JushuitanAppSecret -AppSecret $secret
            }
            if ((Read-Host 'Request a new token from Jushuitan? Type YES to continue') -cne 'YES') {
                Write-Host 'Cancelled. No authorization request was sent.'
                return
            }
            $request = New-JushuitanInitTokenRequest -AppKey $appKey -AppSecret $secret
        } finally {
            $secret = $null
            if ($secretPointer -ne [IntPtr]::Zero) {
                [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
            }
            if ($null -ne $secureSecret) { $secureSecret.Dispose() }
        }

        try {
            $response = Invoke-RestMethod @request
        } catch {
            $status = $_.Exception.Response.StatusCode
            if ($status) { throw "Jushuitan authorization request failed (HTTP $([int]$status))." }
            throw 'The authorization request did not return a usable response. Check the connection and existing authorization before retrying.'
        }

        $token = ConvertFrom-JushuitanTokenResponse $response
        try {
            Save-JushuitanToken -Token $token -Path $tokenPath
        } catch {
            throw 'Jushuitan issued a token, but the token file could not be saved. Check the local folder before retrying.'
        }
        Write-Host "Token obtained. Expires (UTC): $($token.expires_at_utc)"
        Write-Host "Saved locally: $tokenPath"
    } catch {
        [Console]::Error.WriteLine($_.Exception.Message)
        exit 1
    }
}
