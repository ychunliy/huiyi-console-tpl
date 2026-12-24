# Read-only Jushuitan spot check. Run in Windows PowerShell or PowerShell 7.
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^\d{4}-\d{2}-\d{2}$')]
    [string]$Date
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'get-jushuitan-token.ps1')

function Invoke-JushuitanRead {
    param($Path, $Biz, $Auth)

    $request = New-JushuitanSignedRequest -Path $Path -AppSecret $Auth.secret -Fields @{
        app_key = $Auth.key
        access_token = $Auth.token
        timestamp = [string][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        version = '2'
        charset = 'utf-8'
        biz = ($Biz | ConvertTo-Json -Depth 5 -Compress)
    }
    Start-Sleep -Milliseconds 350
    try { $response = Invoke-RestMethod @request }
    catch {
        $http = $_.Exception.Response.StatusCode
        if ($http) { throw "HTTP $([int]$http): $Path" }
        throw "No usable response: $Path"
    }
    $code = [string]$response.code
    if ($code -cne '0') {
        if ($code -ceq '110') {
            $hint = 'API code 110: IP whitelist rejected this request. Open Jushuitan Console > App Details > IP Whitelist.'
            # Show only the address from the documented error format, not the raw API message.
            $match = [regex]::Match([string]$response.msg, '验证IP无效\s*[:：]\s*((?:[0-9]{1,3}\.){3}[0-9]{1,3})(?=\s*(?:[,，]|$))')
            $address = $null
            if ($match.Success -and [System.Net.IPAddress]::TryParse($match.Groups[1].Value, [ref]$address)) {
                $hint += " Public IP reported by Jushuitan: $address."
            }
            throw "$hint Endpoint: $Path"
        }
        if ($code -match '^-?[0-9]{1,8}$') { throw "API code $code : $Path" }
        throw "Unexpected API response: $Path"
    }
    if ($null -eq $response.data) { throw "Missing response data: $Path" }
    return $response.data
}

function Get-JushuitanPages {
    param($Path, $List, $Id, $Filter, $PageSize, $Auth)

    $records = [Collections.Generic.List[object]]::new()
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $expected = $null
    for ($page = 1; $page -le 200; $page++) {
        $biz = $Filter.Clone()
        $biz.page_index = $page
        $biz.page_size = $PageSize
        $data = Invoke-JushuitanRead $Path $biz $Auth
        if ([string]$data.page_index -cne [string]$page -or $data.has_next -isnot [bool] -or
            ($null -ne $data.$List -and $data.$List -isnot [array])) {
            throw "Unexpected pagination: $Path"
        }
        if ($null -ne $data.data_count) {
            if ($null -eq $expected) { $expected = [int]$data.data_count }
            elseif ($expected -ne [int]$data.data_count) { throw "Source count changed during pagination: $Path" }
        }
        $batch = $data.$List
        if ($null -eq $batch -and ($null -eq $data.data_count -or [int]$data.data_count -ne 0)) {
            throw "Missing record list: $Path"
        }
        if ($data.has_next -and ($null -eq $batch -or $batch.Count -eq 0)) {
            throw "Empty intermediate page: $Path"
        }
        foreach ($row in $batch) {
            $rowId = [string]$row.$Id
            if (-not $rowId -or -not $seen.Add($rowId)) { throw "Missing or duplicate record ID: $Path" }
            $records.Add($row)
        }
        if (-not $data.has_next) {
            if ($null -ne $expected -and $expected -ne $records.Count) { throw "Total count mismatch: $Path" }
            return $records.ToArray()
        }
    }
    throw "Safety page limit exceeded: $Path"
}

function Assert-JushuitanDayScope {
    param([object[]]$Rows, [long]$ShopId, [string]$Day, [string]$DateField)
    foreach ($row in $Rows) {
        $value = [string]$row.$DateField
        if ($row.shop_id -ne $ShopId -or -not $value.StartsWith($Day, [StringComparison]::Ordinal)) {
            throw "Response row did not match the requested shop/date ($DateField)."
        }
    }
}

function Measure-JushuitanMoney {
    param([object[]]$Rows, [string]$Field, [switch]$FromPays)

    $sums = @{}
    $seenPayments = @{}
    foreach ($row in $Rows) {
        $currency = ([string]$row.currency).Trim().ToUpperInvariant()
        if (-not $currency) { $currency = 'API未标注币种' }
        if (-not $sums.ContainsKey($currency)) {
            $sums[$currency] = @{ amount = [decimal]0; covered = 0; missing = 0; duplicatePayments = 0 }
        }
        $sum = $sums[$currency]
        if ($FromPays) {
            $payments = @($row.pays | Where-Object {
                $_.is_order_pay -eq $true -and [string]$_.pay_type -ne '-1' -and
                $_.status -notin 'Cancelled','Deleted','Replace','Reset','Reserve'
            })
            if ($payments.Count -eq 0 -or @($payments | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.amount) }).Count -gt 0) {
                $sum.missing++
                continue
            }
            $sum.covered++
            foreach ($payment in $payments) {
                $amount = [decimal]$payment.amount
                $paymentId = [string]$payment.pay_id
                if ($paymentId) {
                    if ($seenPayments.ContainsKey($paymentId)) {
                        $prior = $seenPayments[$paymentId]
                        if ($prior.currency -cne $currency -or $prior.amount -ne $amount) {
                            throw 'A repeated payment ID had conflicting values.'
                        }
                        $sum.duplicatePayments++
                        continue
                    }
                    $seenPayments[$paymentId] = @{currency = $currency; amount = $amount}
                }
                $sum.amount += $amount
            }
        } else {
            if ([string]::IsNullOrWhiteSpace([string]$row.$Field)) { $sum.missing++; continue }
            $sum.amount += [decimal]$row.$Field
            $sum.covered++
        }
    }
    foreach ($currency in ($sums.Keys | Sort-Object)) {
        $sum = $sums[$currency]
        [pscustomobject]@{
            币种 = $currency
            已知金额 = if ($sum.covered -gt 0) { $sum.amount.ToString('0.00') } else { '未取得' }
            有金额条数 = $sum.covered
            无金额条数 = $sum.missing
            重复支付明细已剔除 = $sum.duplicatePayments
        }
    }
}

function Invoke-JushuitanDayCheck {
    param([string]$Day, $Auth)

    $targets = @(
        @{ channel = '天猫'; site = '淘宝天猫'; title = 'gr旗舰店'; query = $false }
        @{ channel = '京东'; site = '京东商城'; title = 'GR官方旗舰店'; query = $true }
        @{ channel = '抖音'; site = '头条放心购'; title = 'GR摩托车装备旗舰店'; query = $true }
    )
    $shops = @(Get-JushuitanPages '/open/shops/query' 'datas' 'shop_id' @{} 100 $Auth)
    $unverified = $false
    foreach ($target in $targets) {
        $matches = @($shops | Where-Object {
            $_.shop_site -eq $target.site -and
            @($_.shop_name, $_.platform_shop_name, $_.nick, $_.short_name) -contains $target.title
        })
        Write-Host "`n[$($target.channel)] $($target.title)"
        if ($matches.Count -ne 1) {
            Write-Host "店铺未唯一匹配（匹配 $($matches.Count) 家），未查询单据。"
            $unverified = $true
            continue
        }
        $shop = $matches[0]
        Write-Host "店铺 ID：$($shop.shop_id)；店铺授权状态（0未授权 1过期 2已授权 3无需授权）：$($shop.session_status)"
        if (-not $target.query) {
            Write-Host '普通接口不覆盖天猫订单和售后，需走奇门。本次未查询，不计为 0。'
            continue
        }
        try {
            $window = @{ shop_id = [long]$shop.shop_id; modified_begin = "$Day 00:00:00"; modified_end = "$Day 23:59:59"; is_get_total = $true }
            $orders = @(Get-JushuitanPages '/open/orders/single/query' 'orders' 'o_id' ($window + @{date_type = 2}) 100 $Auth)
            Assert-JushuitanDayScope $orders $shop.shop_id $Day 'order_date'
            $orderNumbers = @($orders | ForEach-Object { $_.so_id } | Where-Object { $_ } | Sort-Object -Unique -CaseSensitive)
            $changed = @($orders | Where-Object { $_.is_merge -eq $true -or $_.is_split -eq $true -or $_.status -in 'Merged','Split' }).Count
            Write-Host "按下单日：ERP单据 $($orders.Count) 条；不同线上单号字段 $($orderNumbers.Count) 个；拆/合单标记 $changed 条。"
            $orders | Group-Object { $_.status } | ForEach-Object { Write-Host "  订单状态 $($_.Name)：$($_.Count)" }
            Write-Host '这批订单的支付明细金额（按下单日取样，不是当天到账额）：'
            Measure-JushuitanMoney $orders -FromPays | Format-Table -AutoSize | Out-Host
        } catch {
            Write-Host "订单自检失败：$($_.Exception.Message)"
            $unverified = $true
        }
        try {
            $refunds = @(Get-JushuitanPages '/open/refund/single/query' 'datas' 'as_id' ($window + @{date_type = 2}) 50 $Auth)
            Assert-JushuitanDayScope $refunds $shop.shop_id $Day 'confirm_date'
            $successful = @($refunds | Where-Object { $_.shop_status -eq 'SUCCESS' -and $_.status -notin 'Cancelled','Merged','Split' })
            Write-Host "按售后确认日：售后 $($refunds.Count) 条；平台退款成功 $($successful.Count) 条。"
            Write-Host '退款成功单的买家实退字段（未返回的金额不计为 0）：'
            Measure-JushuitanMoney $successful 'receive_refund' | Format-Table -AutoSize | Out-Host
        } catch {
            Write-Host "售后自检失败：$($_.Exception.Message)"
            $unverified = $true
        }
    }
    if ($unverified) { throw 'Some checks were not completed. See the result above.' }
}

if ($MyInvocation.InvocationName -ne '.') {
    $auth = @{}
    try {
        $culture = [Globalization.CultureInfo]::InvariantCulture
        $checkDate = [datetime]::ParseExact($Date, 'yyyy-MM-dd', $culture)
        $today = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).Date
        if ($checkDate -ge $today -or $checkDate -lt $today.AddDays(-90)) {
            throw 'Choose a finished Beijing day within the past 90 days.'
        }
        $tokenPath = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'HuiyiERP/jushuitan-token.local'
        try {
            $local = Get-Content -Raw -LiteralPath $tokenPath | ConvertFrom-Json
            if (-not $local.access_token -or [DateTimeOffset]$local.expires_at_utc -le [DateTimeOffset]::UtcNow) {
                throw 'Invalid token.'
            }
            $auth.token = $local.access_token
            $local = $null
        } catch { throw 'The saved Jushuitan token is missing, invalid, or expired.' }

        $auth.key = (Read-Host 'App Key').Trim()
        if (-not $auth.key) { throw 'App Key is required.' }
        $ack = Read-Host 'Copy the App Secret in your browser, then return and press Enter WITHOUT pasting' -AsSecureString
        if ($null -ne $ack) { $ack.Dispose() }
        $auth.secret = Read-JushuitanClipboardSecret
        if ((Read-Host "Read-only shop/order/refund check for $Date (Beijing). Type YES to continue") -cne 'YES') {
            Write-Host 'Cancelled. No query was sent.'
            return
        }
        Invoke-JushuitanDayCheck $Date $auth
    } catch {
        [Console]::Error.WriteLine($_.Exception.Message)
        exit 1
    } finally { $auth.Clear() }
}
